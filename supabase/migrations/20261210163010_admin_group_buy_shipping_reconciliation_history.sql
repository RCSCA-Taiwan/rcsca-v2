create function public.admin_group_buy_shipping_reconciliation_history_v2(p_proposal uuid,p_offset integer)
returns table(id uuid,recorded_at timestamptz,received numeric,refunded numeric,evidence text)
language plpgsql stable security definer set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;
  if p_offset is null or p_offset<0 then raise exception 'group_buy_settlement_invalid_page'; end if;
  if not exists (select 1 from public.group_buy_proposals_v2 p where p.id=p_proposal and p.status in ('open','closed'))
  then raise exception 'group_buy_formal_settlement_unavailable'; end if;

  return query
  select r.id,r.recorded_at,r.gross_shipping_amount,r.refunded_shipping_amount,r.evidence
  from private.group_buy_v2_shipping_reconciliations r
  where r.proposal_id=p_proposal
  order by r.recorded_at desc,r.id desc
  offset p_offset limit 26;
end;
$$;
revoke all on function public.admin_group_buy_shipping_reconciliation_history_v2(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_shipping_reconciliation_history_v2(uuid,integer) to authenticated;
