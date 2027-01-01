create table private.group_buy_formal_refund_preview_v2 (
  refund_id uuid primary key references public.group_buy_v2_refunds(id)
);
alter table private.group_buy_formal_refund_preview_v2 enable row level security;
revoke all on private.group_buy_formal_refund_preview_v2 from public,anon,authenticated,service_role;

create function private.require_group_buy_refund_staff_v2()
returns void language plpgsql stable security invoker set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=auth.uid() and permission='review_refund'
  ) then raise exception 'group_buy_refund_staff_required'; end if;
end;
$$;
revoke all on function private.require_group_buy_refund_staff_v2() from public,anon,authenticated,service_role;

create function public.admin_group_buy_formal_refund_queue_v2(p_offset integer)
returns table(refund_id uuid,order_id uuid,title text,product_amount numeric,shipping_amount numeric,
  reason text,review_enabled boolean)
language plpgsql stable security definer set search_path=''
as $$
begin
  perform private.require_group_buy_refund_staff_v2();
  if p_offset is null or p_offset<0 then raise exception 'group_buy_refund_invalid_page'; end if;
  return query
  select r.id,o.id,p.title::text,r.product_amount,r.shipping_amount,r.reason,g.refund_id is not null
  from public.group_buy_v2_refunds r
  join public.group_buy_v2_orders o on o.id=r.order_id
  join public.group_buy_proposals_v2 p on p.id=o.proposal_id
  left join private.group_buy_formal_refund_preview_v2 g on g.refund_id=r.id
  where not o.is_preview and r.status='pending' and r.dispute_id is not null
  order by r.created_at,r.id limit 26 offset p_offset;
end;
$$;

create function public.admin_review_group_buy_formal_refund_preview_v2(
  p_refund uuid,p_decision text,p_amount numeric,p_reference text,p_note text,p_confirmed_transfer boolean
)
returns text language plpgsql security definer set search_path=''
as $$
begin
  perform private.require_group_buy_refund_staff_v2();
  perform 1 from private.group_buy_formal_refund_preview_v2 where refund_id=p_refund for share;
  if not found then raise exception 'group_buy_formal_refund_review_closed'; end if;
  if p_decision='paid' and p_confirmed_transfer is distinct from true
  then raise exception 'group_buy_refund_transfer_confirmation_required'; end if;
  return private.group_buy_review_formal_refund_v2(p_refund,p_decision,p_amount,p_reference,p_note);
end;
$$;
revoke all on function public.admin_group_buy_formal_refund_queue_v2(integer),
  public.admin_review_group_buy_formal_refund_preview_v2(uuid,text,numeric,text,text,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_formal_refund_queue_v2(integer),
  public.admin_review_group_buy_formal_refund_preview_v2(uuid,text,numeric,text,text,boolean) to authenticated;
