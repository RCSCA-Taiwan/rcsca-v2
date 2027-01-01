create function public.admin_group_buy_agreed_deduction_evidence_history_v2(p_proposal uuid,p_offset integer)
returns table(request_id uuid,recorded_at timestamptz,product_net numeric,deduction numeric,net_after_deduction numeric,shipping_balance numeric,evidence text)
language plpgsql stable security definer set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;
  if p_offset is null or p_offset<0 then raise exception 'group_buy_settlement_invalid_page'; end if;

  return query
  select e.request_id,e.recorded_at,e.product_net,e.deduction,e.product_net-e.deduction,e.shipping_balance,e.evidence
  from private.group_buy_agreed_deduction_evidence_previews_v2 e
  join private.group_buy_settlement_approval_preview_campaigns_v2 g on g.proposal_id=e.proposal_id
  where e.proposal_id=p_proposal
  order by e.recorded_at desc,e.request_id desc
  offset p_offset limit 26;
end;
$$;
revoke all on function public.admin_group_buy_agreed_deduction_evidence_history_v2(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_agreed_deduction_evidence_history_v2(uuid,integer) to authenticated;
