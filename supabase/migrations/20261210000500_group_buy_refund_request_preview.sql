create table private.group_buy_formal_refund_request_preview_v2 (
  dispute_id uuid primary key references public.group_buy_v2_disputes(id)
);
alter table private.group_buy_formal_refund_request_preview_v2 enable row level security;
revoke all on private.group_buy_formal_refund_request_preview_v2 from public,anon,authenticated,service_role;

create function public.admin_group_buy_refund_request_candidates_v2(p_offset integer)
returns table(dispute_id uuid,order_id uuid,title text,reason text,product_remaining numeric,shipping_remaining numeric)
language plpgsql stable security definer set search_path=''
as $$
begin
  perform private.require_group_buy_refund_staff_v2();
  if p_offset is null or p_offset<0 then raise exception 'group_buy_refund_invalid_page'; end if;
  return query
  select d.id,o.id,p.title::text,d.reason,o.product_total-t.product,o.shipping_fee-t.shipping
  from private.group_buy_formal_refund_request_preview_v2 g
  join public.group_buy_v2_disputes d on d.id=g.dispute_id
  join public.group_buy_v2_orders o on o.id=d.order_id
  join public.group_buy_proposals_v2 p on p.id=o.proposal_id
  cross join lateral (
    select coalesce(sum(r.product_amount),0) as product,coalesce(sum(r.shipping_amount),0) as shipping
    from public.group_buy_v2_refunds r where r.order_id=o.id and r.status in ('pending','paid')
  ) t
  where d.status='open' and d.request_id is not null and not o.is_preview
    and o.status in ('shipped','delivered') and o.paid_at is not null and o.verified_by is not null
    and nullif(btrim(o.payment_reference),'') is not null and o.shipped_at is not null
    and o.dispute_window_closed_at is null and p.status in ('open','closed')
    and (o.product_total>t.product or o.shipping_fee>t.shipping)
    and not exists(select 1 from public.group_buy_v2_settlements s
      where s.proposal_id=p.id and s.status in ('approved','paid'))
  order by d.created_at,d.id limit 26 offset p_offset;
end;
$$;

create function public.admin_request_group_buy_formal_refund_preview_v2(
  p_dispute uuid,p_request uuid,p_product numeric,p_shipping numeric,p_note text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_order uuid;
  v_existing uuid;
  v_refund uuid;
begin
  perform private.require_group_buy_refund_staff_v2();
  perform 1 from private.group_buy_formal_refund_request_preview_v2 where dispute_id=p_dispute for share;
  if not found then raise exception 'group_buy_formal_refund_request_closed'; end if;

  select order_id into strict v_order from public.group_buy_v2_disputes where id=p_dispute;
  perform private.lock_group_buy_formal_post_delivery_order_v2(v_order);
  select id into v_existing from public.group_buy_v2_refunds where order_id=v_order and request_id=p_request;
  if v_existing is not null and not exists (
    select 1 from private.group_buy_formal_refund_preview_v2 where refund_id=v_existing
  ) then raise exception 'group_buy_refund_request_mismatch'; end if;
  v_refund:=private.group_buy_request_formal_refund_v2(p_dispute,p_request,p_product,p_shipping,p_note);
  if v_existing is null then
    insert into private.group_buy_formal_refund_preview_v2(refund_id) values(v_refund);
    insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
    values(auth.uid(),'staff','group_buy_formal_refund_requested_v2','group_buy_refund',v_refund::text);
  end if;
  return v_refund;
end;
$$;

revoke all on function public.admin_group_buy_refund_request_candidates_v2(integer),
  public.admin_request_group_buy_formal_refund_preview_v2(uuid,uuid,numeric,numeric,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_refund_request_candidates_v2(integer),
  public.admin_request_group_buy_formal_refund_preview_v2(uuid,uuid,numeric,numeric,text) to authenticated;
