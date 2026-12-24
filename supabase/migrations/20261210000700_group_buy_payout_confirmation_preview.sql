alter table public.group_buy_v2_staff_permissions
  drop constraint group_buy_v2_staff_permissions_permission_check,
  add constraint group_buy_v2_staff_permissions_permission_check
    check(permission in ('verify_payment','expire_order','review_refund','resolve_dispute','approve_settlement','confirm_payout'));

create table private.group_buy_payout_confirmation_previews_v2 (
  proposal_id uuid primary key references public.group_buy_proposals_v2(id),
  snapshot_id uuid not null unique references private.group_buy_settlement_approval_previews_v2(snapshot_id),
  confirmed_by uuid not null references auth.users(id),
  confirmed_at timestamptz not null default clock_timestamp(),
  amount numeric not null check(amount>0),
  reference text not null unique check(reference ~ '^TEST-[A-Za-z0-9_-]{1,64}$')
);
alter table private.group_buy_payout_confirmation_previews_v2 enable row level security;
revoke all on private.group_buy_payout_confirmation_previews_v2 from public,anon,authenticated,service_role;

create function public.admin_group_buy_settlement_approval_preview_v3(p_proposal uuid,p_snapshot uuid)
returns table(approval_enabled boolean,approved_at timestamptz,note text,payout_enabled boolean,
  payout_confirmed_at timestamptz,payout_amount numeric,payout_reference text)
language sql stable security definer set search_path=''
as $$
  select a.approval_enabled,a.approved_at,a.note,
    a.approval_enabled and a.approved_at is not null and c.proposal_id is null and exists (
      select 1 from public.group_buy_v2_staff_permissions where user_id=auth.uid() and permission='confirm_payout'
    ) and exists(select 1 from private.group_buy_v2_formal_settlement_snapshots s
      where s.id=p_snapshot and (s.review->>'estimated_product_net')::numeric>0),
    case when c.snapshot_id=p_snapshot then c.confirmed_at end,
    case when c.snapshot_id=p_snapshot then c.amount end,
    case when c.snapshot_id=p_snapshot then c.reference end
  from public.admin_group_buy_settlement_approval_preview_v2(p_proposal,p_snapshot) a
  left join private.group_buy_payout_confirmation_previews_v2 c on c.proposal_id=p_proposal;
$$;

create function public.admin_confirm_group_buy_payout_preview_v2(
  p_proposal uuid,p_snapshot uuid,p_amount numeric,p_reference text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid:=auth.uid();
  v_reference text:=btrim(coalesce(p_reference,''));
  v_review jsonb;
  v_previous private.group_buy_payout_confirmation_previews_v2%rowtype;
begin
  if not coalesce(private.is_admin('admin'),false)
    or not exists(select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='approve_settlement')
    or not exists(select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='confirm_payout')
  then raise exception 'group_buy_payout_staff_required'; end if;
  if p_amount is null or p_amount<=0 or p_amount>=1000000000000 or p_amount<>round(p_amount,2)
    or v_reference !~ '^TEST-[A-Za-z0-9_-]{1,64}$'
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
  if (v_review->'settlement_snapshot'->>'product_net')::numeric is distinct from p_amount
  then raise exception 'group_buy_payout_preview_amount_mismatch'; end if;

  insert into private.group_buy_payout_confirmation_previews_v2(proposal_id,snapshot_id,confirmed_by,amount,reference)
  values(p_proposal,p_snapshot,v_actor,p_amount,v_reference);
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'staff','group_buy_payout_preview_confirmed_v2','group_buy_settlement_snapshot',p_snapshot::text);
  return p_snapshot;
end;
$$;
revoke all on function public.admin_group_buy_settlement_approval_preview_v3(uuid,uuid),
  public.admin_confirm_group_buy_payout_preview_v2(uuid,uuid,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_settlement_approval_preview_v3(uuid,uuid),
  public.admin_confirm_group_buy_payout_preview_v2(uuid,uuid,numeric,text) to authenticated;
