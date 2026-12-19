-- Internal review of reconciled formal orders. No settlement or payout mutation.
create function private.group_buy_formal_settlement_review_v2(p_proposal uuid)
returns jsonb language plpgsql stable security invoker set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_proposal public.group_buy_proposals_v2%rowtype;
 v_totals record;
 v_fee numeric;
 v_net numeric;
 v_status text;
begin
 if not exists(select 1 from public.group_buy_v2_staff_permissions
  where user_id=v_actor and permission='approve_settlement')
 then raise exception 'group_buy_settlement_staff_required'; end if;
 select * into v_proposal from public.group_buy_proposals_v2
 where id=p_proposal and status in ('open','closed');
 if not found then raise exception 'group_buy_formal_settlement_unavailable'; end if;
 if not coalesce(
  (v_proposal.proposer_category='enterprise_shop' and v_proposal.fee_base_snapshot=2000 and v_proposal.fee_per_order_snapshot=20)
  or (v_proposal.proposer_category='individual_member' and v_proposal.fee_base_snapshot=1000 and v_proposal.fee_per_order_snapshot=0),false)
 then raise exception 'group_buy_fee_policy_unavailable'; end if;

 with orders as (
  select o.id,o.status,o.paid_at,o.product_total,o.shipping_fee,r.product_refund,r.shipping_refund,r.pending_refund,
   exists(select 1 from public.group_buy_v2_disputes d where d.order_id=o.id and d.status='open') as open_dispute,
   (o.paid_at is not null and o.verified_by is not null and nullif(btrim(o.payment_reference),'') is not null) as verified,
   (o.status='delivered' and o.delivered_at is not null and c.confirmed_at=o.dispute_window_closed_at
    and c.confirmed_at>=o.delivered_at and c.confirmed_at<=statement_timestamp()) is true as cleared
  from public.group_buy_v2_orders o
  left join private.group_buy_v2_delivery_clearances c on c.order_id=o.id
  cross join lateral (
   select coalesce(sum(product_amount) filter(where status='paid'),0) as product_refund,
    coalesce(sum(shipping_amount) filter(where status='paid'),0) as shipping_refund,
    coalesce(bool_or(status='pending'),false) as pending_refund
   from public.group_buy_v2_refunds where order_id=o.id
  ) r
  where o.proposal_id=p_proposal and not o.is_preview
 ), checks as (
  select *,case
   when open_dispute then 'open_dispute'
   when pending_refund then 'pending_refund'
   when status='reserved' then 'unresolved_reservation'
   when status in ('cancelled','expired') and paid_at is null then null
   when not verified then 'payment_unverified'
   when product_refund>product_total or shipping_refund>shipping_fee then 'refund_exceeds_receipts'
   when product_refund=product_total and shipping_refund=shipping_fee then null
   when not cleared then 'delivery_clearance_missing'
  end as hold
  from orders
 )
 select count(*) filter(where verified) as verified_order_count,
  count(*) filter(where verified and hold is null and product_total>product_refund) as eligible_order_count,
  coalesce(sum(product_total) filter(where verified),0) as gross_product_receipts,
  coalesce(sum(product_refund) filter(where verified),0) as refunded_product_amount,
  coalesce(sum(shipping_fee) filter(where verified),0) as gross_shipping_receipts,
  coalesce(sum(shipping_refund) filter(where verified),0) as refunded_shipping_amount,
  coalesce(jsonb_agg(jsonb_build_object('order_id',id,'reason',hold) order by id)
   filter(where hold is not null),'[]'::jsonb) as held_orders
 into v_totals from checks;

 v_fee:=v_proposal.fee_base_snapshot+v_proposal.fee_per_order_snapshot*v_totals.eligible_order_count;
 v_net:=v_totals.gross_product_receipts-v_totals.refunded_product_amount-v_fee;
 v_status:=case
  when v_proposal.status<>'closed' then 'campaign_open'
  when exists(select 1 from public.group_buy_v2_settlements where proposal_id=p_proposal and status in ('approved','paid')) then 'already_settled'
  when jsonb_array_length(v_totals.held_orders)>0 then 'held'
  when v_totals.verified_order_count=0 then 'empty'
  when v_net<0 then 'negative'
  else 'estimated'
 end;
 return to_jsonb(v_totals)||jsonb_build_object(
  'status',v_status,'base_fee',v_proposal.fee_base_snapshot,'per_order_fee',v_proposal.fee_per_order_snapshot,
  'service_fee',v_fee,'estimated_product_net',case when v_status in ('negative','estimated') then v_net end,
  'shipping_balance',v_totals.gross_shipping_receipts-v_totals.refunded_shipping_amount);
end;
$$;

revoke all on function private.group_buy_formal_settlement_review_v2(uuid)
 from public,anon,authenticated,service_role;
