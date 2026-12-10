create table private.group_buy_agreed_deduction_evidence_previews_v2 (
  proposal_id uuid not null references public.group_buy_proposals_v2(id),
  request_id uuid not null,
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  product_net numeric not null,
  deduction numeric(14,2) not null check(deduction>0),
  shipping_balance numeric not null,
  evidence text not null check(char_length(btrim(evidence)) between 1 and 2000),
  primary key(proposal_id,request_id)
);
alter table private.group_buy_agreed_deduction_evidence_previews_v2 enable row level security;
revoke all on private.group_buy_agreed_deduction_evidence_previews_v2 from public,anon,authenticated,service_role;

create function public.admin_group_buy_agreed_deduction_evidence_preview_v2(p_proposal uuid)
returns table(recorded_at timestamptz,product_net numeric,deduction numeric,net_after_deduction numeric,shipping_balance numeric,evidence text)
language plpgsql stable security definer set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;

  return query
  select e.recorded_at,e.product_net,e.deduction,e.product_net-e.deduction,e.shipping_balance,e.evidence
  from private.group_buy_agreed_deduction_evidence_previews_v2 e
  join private.group_buy_settlement_approval_preview_campaigns_v2 g on g.proposal_id=e.proposal_id
  where e.proposal_id=p_proposal
  order by e.recorded_at desc,e.request_id desc limit 1;
end;
$$;

create function public.admin_record_group_buy_agreed_deduction_evidence_preview_v2(
  p_proposal uuid,p_request uuid,p_deduction numeric,p_expected_product_net numeric,p_expected_shipping_balance numeric,p_evidence text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid:=auth.uid();
  v_note text:=btrim(coalesce(p_evidence,''));
  v_previous private.group_buy_agreed_deduction_evidence_previews_v2%rowtype;
  v_estimate record;
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;
  if p_request is null or char_length(v_note) not between 1 and 2000
  then raise exception 'group_buy_agreed_deduction_evidence_required'; end if;
  if p_deduction is null or p_deduction<=0 or p_deduction>=1000000000000 or p_deduction<>round(p_deduction,2)
  then raise exception 'group_buy_agreed_deduction_invalid_amount'; end if;

  perform 1 from private.group_buy_settlement_approval_preview_campaigns_v2 where proposal_id=p_proposal for share;
  if not found then raise exception 'group_buy_settlement_approval_preview_closed'; end if;
  perform 1 from public.group_buy_proposals_v2 where id=p_proposal for update;
  select e.* into v_previous from private.group_buy_agreed_deduction_evidence_previews_v2 e
  where e.proposal_id=p_proposal and e.request_id=p_request;
  if found then
    if (v_previous.recorded_by,v_previous.deduction,v_previous.product_net,v_previous.shipping_balance,v_previous.evidence)
      is distinct from (v_actor,p_deduction,p_expected_product_net,p_expected_shipping_balance,v_note)
    then raise exception 'group_buy_agreed_deduction_request_mismatch'; end if;
    return p_request;
  end if;

  select * into v_estimate from public.admin_group_buy_agreed_deduction_preview_v2(p_proposal,p_deduction);
  if not found or (v_estimate.product_net,v_estimate.shipping_balance)
    is distinct from (p_expected_product_net,p_expected_shipping_balance)
  then raise exception 'group_buy_agreed_deduction_estimate_changed'; end if;

  insert into private.group_buy_agreed_deduction_evidence_previews_v2(
    proposal_id,request_id,recorded_by,product_net,deduction,shipping_balance,evidence
  ) values(p_proposal,p_request,v_actor,v_estimate.product_net,p_deduction,v_estimate.shipping_balance,v_note);
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'staff','group_buy_agreed_deduction_evidence_preview_recorded_v2','group_buy_proposal',p_proposal::text);
  return p_request;
end;
$$;

revoke all on function public.admin_group_buy_agreed_deduction_evidence_preview_v2(uuid),
  public.admin_record_group_buy_agreed_deduction_evidence_preview_v2(uuid,uuid,numeric,numeric,numeric,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_agreed_deduction_evidence_preview_v2(uuid),
  public.admin_record_group_buy_agreed_deduction_evidence_preview_v2(uuid,uuid,numeric,numeric,numeric,text) to authenticated;
