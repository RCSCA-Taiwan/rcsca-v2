create function public.admin_capture_group_buy_settlement_snapshot_v2(p_proposal uuid,p_request uuid)
returns uuid language sql security definer set search_path=''
as $$
  select private.group_buy_capture_formal_settlement_snapshot_v2(p_proposal,p_request);
$$;
revoke all on function public.admin_capture_group_buy_settlement_snapshot_v2(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_capture_group_buy_settlement_snapshot_v2(uuid,uuid) to authenticated;
