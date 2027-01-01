create index group_buy_v2_shipping_reconciliations_latest_idx
  on private.group_buy_v2_shipping_reconciliations(proposal_id,recorded_at desc,id desc);

create or replace function public.admin_group_buy_formal_settlement_review_v2(p_proposal uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  v_review jsonb;
  v_receipt jsonb;
begin
  if not coalesce(private.is_admin('admin'),false)
  then raise exception 'group_buy_settlement_staff_required'; end if;
  v_review:=private.group_buy_formal_settlement_review_v2(p_proposal);
  select jsonb_build_object(
    'recorded_at',r.recorded_at,
    'gross',r.gross_shipping_amount,
    'refunded',r.refunded_shipping_amount,
    'matches_current_review',coalesce(v_review->>'status' in ('estimated','negative')
      and r.gross_shipping_amount=(v_review->>'gross_shipping_receipts')::numeric
      and r.refunded_shipping_amount=(v_review->>'refunded_shipping_amount')::numeric,false)
  ) into v_receipt
  from private.group_buy_v2_shipping_reconciliations r
  where r.proposal_id=p_proposal
  order by r.recorded_at desc,r.id desc limit 1;
  return v_review || jsonb_build_object('shipping_reconciliation',v_receipt);
end;
$$;
