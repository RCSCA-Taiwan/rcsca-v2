create function private.group_buy_snapshot_payout_preview_amount_v2(p_proposal uuid,p_snapshot uuid)
returns numeric language sql stable security invoker set search_path=''
as $$
  select (s.review->>'estimated_product_net')::numeric-coalesce(e.deduction,0)
  from private.group_buy_v2_formal_settlement_snapshots s
  left join private.group_buy_deduction_snapshot_links_v2 l on l.snapshot_id=s.id and l.proposal_id=s.proposal_id
  left join private.group_buy_agreed_deduction_evidence_previews_v2 e
    on e.proposal_id=l.proposal_id and e.request_id=l.request_id
  where s.proposal_id=p_proposal and s.id=p_snapshot;
$$;
revoke all on function private.group_buy_snapshot_payout_preview_amount_v2(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.admin_group_buy_settlement_approval_preview_v3(p_proposal uuid,p_snapshot uuid)
returns table(approval_enabled boolean,approved_at timestamptz,note text,payout_enabled boolean,
  payout_confirmed_at timestamptz,payout_amount numeric,payout_reference text)
language sql stable security definer set search_path=''
as $$
  select a.approval_enabled,a.approved_at,a.note,
    a.approval_enabled and a.approved_at is not null and c.proposal_id is null and exists (
      select 1 from public.group_buy_v2_staff_permissions where user_id=auth.uid() and permission='confirm_payout'
    ) and private.group_buy_snapshot_payout_preview_amount_v2(p_proposal,p_snapshot)>=0,
    case when c.snapshot_id=p_snapshot then c.confirmed_at end,
    case when c.snapshot_id=p_snapshot then c.amount end,
    case when c.snapshot_id=p_snapshot then c.reference end
  from public.admin_group_buy_settlement_approval_preview_v2(p_proposal,p_snapshot) a
  left join private.group_buy_payout_confirmation_previews_v2 c on c.proposal_id=p_proposal;
$$;

create function public.admin_group_buy_settlement_approval_preview_v4(p_proposal uuid,p_snapshot uuid)
returns table(approval_enabled boolean,approved_at timestamptz,note text,payout_enabled boolean,
  payout_confirmed_at timestamptz,payout_amount numeric,payout_reference text,expected_payout_amount numeric)
language sql stable security definer set search_path=''
as $$
  select a.*,case when a.approval_enabled
    then private.group_buy_snapshot_payout_preview_amount_v2(p_proposal,p_snapshot) end
  from public.admin_group_buy_settlement_approval_preview_v3(p_proposal,p_snapshot) a;
$$;
revoke all on function public.admin_group_buy_settlement_approval_preview_v4(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_settlement_approval_preview_v4(uuid,uuid) to authenticated;

create or replace function public.admin_confirm_group_buy_payout_preview_v2(
  p_proposal uuid,p_snapshot uuid,p_amount numeric,p_reference text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid:=auth.uid();
  v_reference text:=nullif(btrim(coalesce(p_reference,'')),'');
  v_review jsonb;
  v_expected_amount numeric;
  v_previous private.group_buy_payout_confirmation_previews_v2%rowtype;
begin
  if not coalesce(private.is_admin('admin'),false)
    or not exists(select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='approve_settlement')
    or not exists(select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='confirm_payout')
  then raise exception 'group_buy_payout_staff_required'; end if;
  if p_amount is null or p_amount<0 or p_amount>=1000000000000 or p_amount<>round(p_amount,2)
    or (p_amount=0 and v_reference is not null)
    or (p_amount>0 and coalesce(v_reference,'') !~ '^TEST-[A-Za-z0-9_-]{1,64}$')
  then raise exception 'group_buy_payout_preview_invalid_evidence'; end if;

  perform 1 from private.group_buy_settlement_approval_preview_campaigns_v2 where proposal_id=p_proposal for share;
  if not found then raise exception 'group_buy_settlement_approval_preview_closed'; end if;
  perform 1 from public.group_buy_proposals_v2 where id=p_proposal for update;

  select * into v_previous from private.group_buy_payout_confirmation_previews_v2 where proposal_id=p_proposal;
  if found then
    if (v_previous.snapshot_id,v_previous.confirmed_by,v_previous.amount,v_previous.reference)
      is distinct from (p_snapshot,v_actor,p_amount,v_reference)
    then raise exception 'group_buy_payout_preview_already_confirmed'; end if;
    return p_snapshot;
  end if;

  if not exists(select 1 from private.group_buy_settlement_approval_previews_v2 a
    join private.group_buy_v2_formal_settlement_snapshots s on s.id=a.snapshot_id
    where s.proposal_id=p_proposal and s.id=p_snapshot)
  then raise exception 'group_buy_payout_preview_requires_approval'; end if;

  v_review:=public.admin_group_buy_formal_settlement_review_v2(p_proposal);
  if v_review->>'draft_readiness' is distinct from 'ready'
    or v_review->'settlement_snapshot'->>'id' is distinct from p_snapshot::text
    or v_review->'settlement_snapshot'->'matches_current_review' is distinct from 'true'::jsonb
  then raise exception 'group_buy_settlement_approval_snapshot_stale'; end if;
  v_expected_amount:=private.group_buy_snapshot_payout_preview_amount_v2(p_proposal,p_snapshot);
  if v_expected_amount<0 then raise exception 'group_buy_payout_preview_negative_balance'; end if;
  if v_expected_amount is distinct from p_amount
  then raise exception 'group_buy_payout_preview_amount_mismatch'; end if;

  insert into private.group_buy_payout_confirmation_previews_v2(proposal_id,snapshot_id,confirmed_by,amount,reference)
  values(p_proposal,p_snapshot,v_actor,p_amount,v_reference);
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'staff',case when p_amount=0 then 'group_buy_zero_payout_preview_closed_v2'
    else 'group_buy_payout_preview_confirmed_v2' end,'group_buy_settlement_snapshot',p_snapshot::text);
  return p_snapshot;
end;
$$;

create or replace function public.admin_link_group_buy_deduction_snapshot_preview_v2(p_proposal uuid,p_snapshot uuid,p_request uuid)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_link uuid;
  v_review jsonb;
  v_evidence private.group_buy_agreed_deduction_evidence_previews_v2%rowtype;
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;

  perform 1 from private.group_buy_settlement_approval_preview_campaigns_v2 where proposal_id=p_proposal for share;
  if not found then raise exception 'group_buy_settlement_approval_preview_closed'; end if;
  perform 1 from public.group_buy_proposals_v2 where id=p_proposal for update;

  v_link:=public.admin_group_buy_deduction_snapshot_link_preview_v2(p_proposal,p_snapshot);
  if v_link is not null then
    if v_link is distinct from p_request then raise exception 'group_buy_deduction_snapshot_already_linked'; end if;
    return v_link;
  end if;

  if exists(select 1 from private.group_buy_settlement_approval_previews_v2 a
    join private.group_buy_v2_formal_settlement_snapshots s on s.id=a.snapshot_id
    where a.snapshot_id=p_snapshot and s.proposal_id=p_proposal)
  then raise exception 'group_buy_deduction_snapshot_already_approved'; end if;

  v_review:=public.admin_group_buy_formal_settlement_review_v2(p_proposal);
  if v_review->'settlement_snapshot'->>'id' is distinct from p_snapshot::text
    or v_review->'settlement_snapshot'->'matches_current_review' is distinct from 'true'::jsonb
  then raise exception 'group_buy_settlement_approval_snapshot_stale'; end if;

  select e.* into v_evidence from private.group_buy_agreed_deduction_evidence_previews_v2 e
  where e.proposal_id=p_proposal and e.request_id=p_request;
  if not found or (v_evidence.product_net,v_evidence.shipping_balance) is distinct from (
    (v_review->'settlement_snapshot'->>'product_net')::numeric,
    (v_review->'settlement_snapshot'->>'shipping_balance')::numeric
  ) then raise exception 'group_buy_deduction_snapshot_amount_mismatch'; end if;

  insert into private.group_buy_deduction_snapshot_links_v2(snapshot_id,proposal_id,request_id,linked_by)
  values(p_snapshot,p_proposal,p_request,auth.uid());
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(auth.uid(),'staff','group_buy_deduction_snapshot_linked_v2','group_buy_settlement_snapshot',p_snapshot::text);
  return p_request;
end;
$$;
