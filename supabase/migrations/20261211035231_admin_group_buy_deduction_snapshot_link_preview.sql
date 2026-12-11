create table private.group_buy_deduction_snapshot_links_v2 (
  snapshot_id uuid primary key references private.group_buy_v2_formal_settlement_snapshots(id),
  proposal_id uuid not null,
  request_id uuid not null,
  linked_by uuid not null references auth.users(id),
  linked_at timestamptz not null default clock_timestamp(),
  foreign key(proposal_id,request_id)
    references private.group_buy_agreed_deduction_evidence_previews_v2(proposal_id,request_id)
);
alter table private.group_buy_deduction_snapshot_links_v2 enable row level security;
revoke all on private.group_buy_deduction_snapshot_links_v2 from public,anon,authenticated,service_role;

create function public.admin_group_buy_deduction_snapshot_link_preview_v2(p_proposal uuid,p_snapshot uuid)
returns uuid language plpgsql stable security definer set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;

  return (select l.request_id from private.group_buy_deduction_snapshot_links_v2 l
    join private.group_buy_settlement_approval_preview_campaigns_v2 g on g.proposal_id=l.proposal_id
    where l.proposal_id=p_proposal and l.snapshot_id=p_snapshot);
end;
$$;

create function public.admin_link_group_buy_deduction_snapshot_preview_v2(p_proposal uuid,p_snapshot uuid,p_request uuid)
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

revoke all on function public.admin_group_buy_deduction_snapshot_link_preview_v2(uuid,uuid),
  public.admin_link_group_buy_deduction_snapshot_preview_v2(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_deduction_snapshot_link_preview_v2(uuid,uuid),
  public.admin_link_group_buy_deduction_snapshot_preview_v2(uuid,uuid,uuid) to authenticated;
