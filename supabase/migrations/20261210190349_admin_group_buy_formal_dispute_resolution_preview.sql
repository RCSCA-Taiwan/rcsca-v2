create table private.group_buy_formal_dispute_resolution_preview_v2 (
  dispute_id uuid primary key references public.group_buy_v2_disputes(id)
);
alter table private.group_buy_formal_dispute_resolution_preview_v2 enable row level security;
revoke all on private.group_buy_formal_dispute_resolution_preview_v2 from public,anon,authenticated,service_role;

create function private.require_group_buy_dispute_staff_v2()
returns void language plpgsql stable security invoker set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=auth.uid() and permission='resolve_dispute'
  ) then raise exception 'group_buy_dispute_staff_required'; end if;
end;
$$;
revoke all on function private.require_group_buy_dispute_staff_v2() from public,anon,authenticated,service_role;

create function public.admin_group_buy_dispute_resolution_queue_v2(p_offset integer)
returns table(dispute_id uuid,order_id uuid,title text,reason text,pending_refund boolean)
language plpgsql stable security definer set search_path=''
as $$
begin
  perform private.require_group_buy_dispute_staff_v2();
  if p_offset is null or p_offset<0 then raise exception 'group_buy_dispute_invalid_page'; end if;

  return query
  select d.id,o.id,p.title::text,d.reason,exists(
    select 1 from public.group_buy_v2_refunds r where r.order_id=o.id and r.status='pending'
  )
  from private.group_buy_formal_dispute_resolution_preview_v2 g
  join public.group_buy_v2_disputes d on d.id=g.dispute_id
  join public.group_buy_v2_orders o on o.id=d.order_id
  join public.group_buy_proposals_v2 p on p.id=o.proposal_id
  where d.status='open' and d.request_id is not null and not o.is_preview
    and o.status in ('shipped','delivered') and o.paid_at is not null and o.verified_by is not null
    and nullif(btrim(o.payment_reference),'') is not null and o.shipped_at is not null
    and p.status in ('open','closed')
    and not exists(select 1 from public.group_buy_v2_settlements s
      where s.proposal_id=p.id and s.status in ('approved','paid'))
  order by d.created_at,d.id offset p_offset limit 26;
end;
$$;

create function public.admin_resolve_group_buy_formal_dispute_preview_v2(p_dispute uuid,p_resolution text)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_order uuid;
  v_status text;
begin
  perform private.require_group_buy_dispute_staff_v2();
  perform 1 from private.group_buy_formal_dispute_resolution_preview_v2 where dispute_id=p_dispute for share;
  if not found then raise exception 'group_buy_formal_dispute_preview_closed'; end if;

  select d.order_id into strict v_order from public.group_buy_v2_disputes d where d.id=p_dispute;
  perform private.lock_group_buy_formal_post_delivery_order_v2(v_order);
  select d.status into strict v_status from public.group_buy_v2_disputes d where d.id=p_dispute for update;
  perform private.group_buy_resolve_formal_dispute_v2(p_dispute,p_resolution);

  if v_status='open' then
    insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
    values(auth.uid(),'staff','group_buy_formal_dispute_preview_resolved_v2','group_buy_dispute',p_dispute::text);
  end if;
  return p_dispute;
end;
$$;

revoke all on function public.admin_group_buy_dispute_resolution_queue_v2(integer),
  public.admin_resolve_group_buy_formal_dispute_preview_v2(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_dispute_resolution_queue_v2(integer),
  public.admin_resolve_group_buy_formal_dispute_preview_v2(uuid,text) to authenticated;
