create index group_buy_v2_formal_settlement_snapshots_latest_idx
  on private.group_buy_v2_formal_settlement_snapshots(proposal_id,captured_at desc,id desc);

create or replace function public.admin_group_buy_formal_settlement_review_v2(p_proposal uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  v_review jsonb;
  v_receipt jsonb;
  v_readiness text;
  v_shipping_id uuid;
  v_history jsonb;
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
  ),r.id into v_receipt,v_shipping_id
  from private.group_buy_v2_shipping_reconciliations r
  where r.proposal_id=p_proposal
  order by r.recorded_at desc,r.id desc limit 1;
  v_readiness:=case
    when v_review->>'status'<>'estimated' then v_review->>'status'
    when exists (
      select 1 from public.group_buy_v2_settlements
      where proposal_id=p_proposal and status<>'void'
    ) then 'existing_draft'
    when v_receipt is null then 'shipping_unrecorded'
    when (v_receipt->>'matches_current_review')::boolean is distinct from true then 'shipping_stale'
    else 'ready'
  end;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',s.id,'captured_at',s.captured_at,
    'product_net',s.review->'estimated_product_net',
    'shipping_balance',s.review->'shipping_balance',
    'matches_current_review',coalesce(v_readiness='ready'
      and s.shipping_reconciliation_id=v_shipping_id and s.review <@ v_review,false)
  ) order by s.captured_at desc,s.id desc),'[]'::jsonb) into v_history
  from (
    select id,captured_at,review,shipping_reconciliation_id
    from private.group_buy_v2_formal_settlement_snapshots
    where proposal_id=p_proposal
    order by captured_at desc,id desc limit 11
  ) s;
  return v_review || jsonb_build_object(
    'shipping_reconciliation',v_receipt,'draft_readiness',v_readiness,
    'settlement_snapshot',v_history->0,'prior_settlement_snapshots',v_history-0);
end;
$$;
