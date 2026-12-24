create table private.group_buy_settlement_approval_preview_campaigns_v2 (
  proposal_id uuid primary key references public.group_buy_proposals_v2(id)
);
create table private.group_buy_settlement_approval_previews_v2 (
  snapshot_id uuid primary key references private.group_buy_v2_formal_settlement_snapshots(id),
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null default clock_timestamp(),
  note text not null check (length(btrim(note)) between 1 and 2000)
);
alter table private.group_buy_settlement_approval_preview_campaigns_v2 enable row level security;
alter table private.group_buy_settlement_approval_previews_v2 enable row level security;
revoke all on private.group_buy_settlement_approval_preview_campaigns_v2,
  private.group_buy_settlement_approval_previews_v2 from public,anon,authenticated,service_role;

create function public.admin_group_buy_settlement_approval_preview_v2(p_proposal uuid,p_snapshot uuid)
returns table(approval_enabled boolean,approved_at timestamptz,note text)
language plpgsql stable security definer set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;
  return query
  select g.proposal_id is not null,a.approved_at,a.note
  from private.group_buy_v2_formal_settlement_snapshots s
  left join private.group_buy_settlement_approval_preview_campaigns_v2 g on g.proposal_id=s.proposal_id
  left join private.group_buy_settlement_approval_previews_v2 a on a.snapshot_id=s.id
  where s.proposal_id=p_proposal and s.id=p_snapshot;
end;
$$;

create function public.admin_approve_group_buy_settlement_preview_v2(p_proposal uuid,p_snapshot uuid,p_note text)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid:=auth.uid();
  v_note text:=btrim(coalesce(p_note,''));
  v_review jsonb;
  v_previous private.group_buy_settlement_approval_previews_v2%rowtype;
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=v_actor and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;
  if length(v_note) not between 1 and 2000 then raise exception 'group_buy_settlement_approval_note_required'; end if;

  perform 1 from private.group_buy_settlement_approval_preview_campaigns_v2 where proposal_id=p_proposal for share;
  if not found then raise exception 'group_buy_settlement_approval_preview_closed'; end if;

  perform 1 from public.group_buy_proposals_v2 where id=p_proposal for update;
  select a.* into v_previous
  from private.group_buy_settlement_approval_previews_v2 a
  join private.group_buy_v2_formal_settlement_snapshots s on s.id=a.snapshot_id
  where a.snapshot_id=p_snapshot and s.proposal_id=p_proposal;
  if found then
    if v_previous.approved_by<>v_actor or v_previous.note<>v_note
    then raise exception 'group_buy_settlement_preview_already_approved'; end if;
    return p_snapshot;
  end if;

  v_review:=public.admin_group_buy_formal_settlement_review_v2(p_proposal);
  if v_review->>'draft_readiness' is distinct from 'ready'
    or v_review->'settlement_snapshot'->>'id' is distinct from p_snapshot::text
    or v_review->'settlement_snapshot'->'matches_current_review' is distinct from 'true'::jsonb
  then raise exception 'group_buy_settlement_approval_snapshot_stale'; end if;

  insert into private.group_buy_settlement_approval_previews_v2(snapshot_id,approved_by,note)
  values(p_snapshot,v_actor,v_note);
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'staff','group_buy_settlement_preview_approved_v2','group_buy_settlement_snapshot',p_snapshot::text);
  return p_snapshot;
end;
$$;

revoke all on function public.admin_group_buy_settlement_approval_preview_v2(uuid,uuid),
  public.admin_approve_group_buy_settlement_preview_v2(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_settlement_approval_preview_v2(uuid,uuid),
  public.admin_approve_group_buy_settlement_preview_v2(uuid,uuid,text) to authenticated;
