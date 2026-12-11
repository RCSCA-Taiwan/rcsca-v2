create function public.admin_group_buy_shipping_orders_v2(p_proposal uuid,p_offset integer)
returns table (order_id uuid,received numeric,refunded numeric,balance numeric)
language plpgsql stable security definer set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;
  if p_offset is null or p_offset<0 then raise exception 'group_buy_settlement_invalid_page'; end if;
  if not exists (select 1 from public.group_buy_proposals_v2 where id=p_proposal and status in ('open','closed'))
  then raise exception 'group_buy_formal_settlement_unavailable'; end if;

  return query
  select o.id,o.shipping_fee::numeric,r.shipping_refund,o.shipping_fee-r.shipping_refund
  from (
    select candidate.id,candidate.shipping_fee
    from public.group_buy_v2_orders candidate
    where candidate.proposal_id=p_proposal and not candidate.is_preview
      and candidate.paid_at is not null and candidate.verified_by is not null
      and nullif(btrim(candidate.payment_reference),'') is not null
    order by candidate.id offset p_offset limit 26
  ) o
  cross join lateral (
    select coalesce(sum(refund.shipping_amount),0) as shipping_refund
    from public.group_buy_v2_refunds refund where refund.order_id=o.id and refund.status='paid'
  ) r
  order by o.id;
end;
$$;
revoke all on function public.admin_group_buy_shipping_orders_v2(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_shipping_orders_v2(uuid,integer) to authenticated;
