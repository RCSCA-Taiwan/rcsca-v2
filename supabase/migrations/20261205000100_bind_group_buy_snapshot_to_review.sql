create function private.group_buy_capture_formal_settlement_snapshot_v2(p_proposal uuid,p_request uuid,p_expected_review jsonb)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
  v_actor uuid:=auth.uid();
  v_existing private.group_buy_v2_formal_settlement_snapshots%rowtype;
  v_review jsonb;
  v_shipping uuid;
  v_id uuid;
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=v_actor and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;
  if p_request is null then raise exception 'group_buy_settlement_snapshot_request_required'; end if;

  perform 1 from public.group_buy_proposals_v2 where id=p_proposal for update;
  if not found then raise exception 'group_buy_formal_settlement_unavailable'; end if;
  select * into v_existing from private.group_buy_v2_formal_settlement_snapshots
  where proposal_id=p_proposal and request_id=p_request;
  if found then
    if v_existing.captured_by<>v_actor then raise exception 'group_buy_settlement_snapshot_request_mismatch'; end if;
    return v_existing.id;
  end if;

  v_review:=public.admin_group_buy_formal_settlement_review_v2(p_proposal);
  if v_review->>'draft_readiness' is distinct from 'ready'
  then raise exception 'group_buy_settlement_snapshot_held'; end if;
  if p_expected_review is not null and v_review is distinct from p_expected_review
  then raise exception 'group_buy_settlement_snapshot_review_changed'; end if;
  select id into strict v_shipping from private.group_buy_v2_shipping_reconciliations
  where proposal_id=p_proposal order by recorded_at desc,id desc limit 1;

  insert into private.group_buy_v2_formal_settlement_snapshots(
    proposal_id,request_id,shipping_reconciliation_id,review,captured_by
  ) values (
    p_proposal,p_request,v_shipping,jsonb_build_object(
      'verified_order_count',v_review->'verified_order_count',
      'eligible_order_count',v_review->'eligible_order_count',
      'gross_product_receipts',v_review->'gross_product_receipts',
      'refunded_product_amount',v_review->'refunded_product_amount',
      'base_fee',v_review->'base_fee',
      'per_order_fee',v_review->'per_order_fee',
      'service_fee',v_review->'service_fee',
      'estimated_product_net',v_review->'estimated_product_net',
      'gross_shipping_receipts',v_review->'gross_shipping_receipts',
      'refunded_shipping_amount',v_review->'refunded_shipping_amount',
      'shipping_balance',v_review->'shipping_balance'
    ),v_actor
  ) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function private.group_buy_capture_formal_settlement_snapshot_v2(uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function private.group_buy_capture_formal_settlement_snapshot_v2(p_proposal uuid,p_request uuid)
returns uuid language sql security invoker set search_path=''
as $$
  select private.group_buy_capture_formal_settlement_snapshot_v2(p_proposal,p_request,null::jsonb);
$$;

drop function public.admin_capture_group_buy_settlement_snapshot_v2(uuid,uuid);
create function public.admin_capture_group_buy_settlement_snapshot_v2(p_proposal uuid,p_request uuid,p_expected_review jsonb)
returns uuid language plpgsql security definer set search_path=''
as $$
begin
  if jsonb_typeof(p_expected_review) is distinct from 'object'
  then raise exception 'group_buy_settlement_snapshot_review_required'; end if;
  return private.group_buy_capture_formal_settlement_snapshot_v2(p_proposal,p_request,p_expected_review);
end;
$$;
revoke all on function public.admin_capture_group_buy_settlement_snapshot_v2(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.admin_capture_group_buy_settlement_snapshot_v2(uuid,uuid,jsonb) to authenticated;
