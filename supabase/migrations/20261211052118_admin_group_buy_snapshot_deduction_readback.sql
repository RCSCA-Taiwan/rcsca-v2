create function public.admin_group_buy_snapshot_deduction_evidence_v2(p_proposal uuid,p_snapshot uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare v_request uuid;
begin
  v_request:=public.admin_group_buy_deduction_snapshot_link_preview_v2(p_proposal,p_snapshot);
  return (select jsonb_build_object(
    'deduction',e.deduction,
    'net_after_deduction',e.product_net-e.deduction,
    'evidence',e.evidence,
    'recorded_at',e.recorded_at
  ) from private.group_buy_agreed_deduction_evidence_previews_v2 e
  where e.proposal_id=p_proposal and e.request_id=v_request);
end;
$$;
revoke all on function public.admin_group_buy_snapshot_deduction_evidence_v2(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_snapshot_deduction_evidence_v2(uuid,uuid) to authenticated;
