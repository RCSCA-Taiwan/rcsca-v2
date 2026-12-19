create function public.admin_group_buy_payout_preview_register_v2(p_offset integer)
returns table(proposal_id uuid,snapshot_id uuid,title text,confirmed_at timestamptz,amount numeric,reference text)
language plpgsql stable security definer set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;
  if p_offset is null or p_offset<0 then raise exception 'group_buy_settlement_invalid_page'; end if;

  return query
  select c.proposal_id,c.snapshot_id,p.title::text,c.confirmed_at,c.amount,c.reference
  from private.group_buy_payout_confirmation_previews_v2 c
  join private.group_buy_settlement_approval_preview_campaigns_v2 g on g.proposal_id=c.proposal_id
  join public.group_buy_proposals_v2 p on p.id=c.proposal_id
  order by c.confirmed_at desc,c.proposal_id desc offset p_offset limit 26;
end;
$$;
revoke all on function public.admin_group_buy_payout_preview_register_v2(integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_payout_preview_register_v2(integer) to authenticated;
