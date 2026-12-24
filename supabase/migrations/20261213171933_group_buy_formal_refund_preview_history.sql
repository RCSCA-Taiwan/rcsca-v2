create function public.admin_group_buy_refund_preview_history_v2(p_offset integer)
returns table(refund_id uuid,order_id uuid,title text,product_amount numeric,shipping_amount numeric,
  reason text,status text,reviewed_at timestamptz,review_note text,reference text)
language plpgsql stable security definer set search_path=''
as $$
begin
  perform private.require_group_buy_refund_staff_v2();
  if p_offset is null or p_offset<0 then raise exception 'group_buy_refund_invalid_page'; end if;

  return query
  select r.id,o.id,p.title::text,r.product_amount,r.shipping_amount,r.reason,r.status,
    r.reviewed_at,r.review_note,r.refund_bank_reference
  from private.group_buy_formal_refund_preview_v2 g
  join public.group_buy_v2_refunds r on r.id=g.refund_id
  join public.group_buy_v2_orders o on o.id=r.order_id
  join public.group_buy_proposals_v2 p on p.id=o.proposal_id
  where not o.is_preview and r.dispute_id is not null and r.status in ('paid','rejected')
  order by r.reviewed_at desc,r.id desc offset p_offset limit 26;
end;
$$;
revoke all on function public.admin_group_buy_refund_preview_history_v2(integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_refund_preview_history_v2(integer) to authenticated;
