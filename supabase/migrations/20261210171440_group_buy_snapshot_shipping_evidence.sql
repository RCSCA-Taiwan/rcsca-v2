create or replace function public.admin_group_buy_snapshot_breakdown_v2(p_proposal uuid,p_snapshot uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  v_breakdown jsonb;
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;

  select jsonb_build_object(
    'verified_order_count',review->'verified_order_count',
    'eligible_order_count',review->'eligible_order_count',
    'gross_product_receipts',review->'gross_product_receipts',
    'refunded_product_amount',review->'refunded_product_amount',
    'base_fee',review->'base_fee',
    'per_order_fee',review->'per_order_fee',
    'service_fee',review->'service_fee',
    'gross_shipping_receipts',review->'gross_shipping_receipts',
    'refunded_shipping_amount',review->'refunded_shipping_amount',
    'shipping_reconciliation',case when r.id is not null then jsonb_build_object(
      'recorded_at',r.recorded_at,
      'evidence',r.evidence
    ) end
  ) into v_breakdown
  from private.group_buy_v2_formal_settlement_snapshots s
  left join private.group_buy_v2_shipping_reconciliations r
    on r.id=s.shipping_reconciliation_id and r.proposal_id=s.proposal_id
  where s.proposal_id=p_proposal and s.id=p_snapshot;
  return v_breakdown;
end;
$$;
revoke all on function public.admin_group_buy_snapshot_breakdown_v2(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_snapshot_breakdown_v2(uuid,uuid) to authenticated;
