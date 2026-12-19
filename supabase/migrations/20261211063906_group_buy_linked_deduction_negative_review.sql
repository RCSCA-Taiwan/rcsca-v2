create function private.group_buy_negative_balance_review_basis_v2(p_proposal uuid,p_review jsonb)
returns jsonb language plpgsql stable security invoker set search_path=''
as $$
declare
  v_snapshot uuid;
  v_amount numeric;
begin
  if p_review->>'status'='negative' then return p_review; end if;
  if p_review->'settlement_snapshot'->'matches_current_review' is distinct from 'true'::jsonb
  then return null; end if;

  v_snapshot:=(p_review->'settlement_snapshot'->>'id')::uuid;
  v_amount:=private.group_buy_snapshot_payout_preview_amount_v2(p_proposal,v_snapshot);
  if v_amount is not null and v_amount<0 then
    return p_review || jsonb_build_object('estimated_product_net',v_amount,'deduction_snapshot_id',v_snapshot);
  end if;
  return null;
end;
$$;
revoke all on function private.group_buy_negative_balance_review_basis_v2(uuid,jsonb)
  from public,anon,authenticated,service_role;

create or replace function public.admin_group_buy_negative_balance_preview_v2(p_proposal uuid,p_expected_review jsonb)
returns table(recorded_at timestamptz,note text,product_net numeric,matches_current boolean)
language plpgsql stable security definer set search_path=''
as $$
declare
  v_review jsonb;
begin
  if not exists(select 1 from private.group_buy_settlement_approval_preview_campaigns_v2 where proposal_id=p_proposal)
  then return; end if;
  v_review:=public.admin_group_buy_formal_settlement_review_v2(p_proposal);
  if v_review is distinct from p_expected_review then return; end if;
  v_review:=private.group_buy_negative_balance_review_basis_v2(p_proposal,v_review);
  if v_review is null then return; end if;
  return query select r.recorded_at,r.note,(r.review->>'estimated_product_net')::numeric,
    coalesce(r.review=v_review,false)
  from (select 1) enabled left join lateral (
    select h.recorded_at,h.note,h.review from private.group_buy_negative_balance_reviews_v2 h
    where h.proposal_id=p_proposal
    order by (h.review=v_review) desc,h.recorded_at desc,h.id desc limit 1
  ) r on true;
end;
$$;

create or replace function public.admin_record_group_buy_negative_balance_preview_v2(
  p_proposal uuid,p_expected_review jsonb,p_note text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid:=auth.uid();
  v_note text:=btrim(coalesce(p_note,''));
  v_review jsonb;
  v_previous private.group_buy_negative_balance_reviews_v2%rowtype;
  v_id uuid;
begin
  if not coalesce(private.is_admin('admin'),false)
    or not exists(select 1 from public.group_buy_v2_staff_permissions
      where user_id=v_actor and permission='approve_settlement')
  then raise exception 'group_buy_settlement_staff_required'; end if;
  if char_length(v_note) not between 1 and 2000
  then raise exception 'group_buy_negative_balance_note_required'; end if;

  perform 1 from private.group_buy_settlement_approval_preview_campaigns_v2 where proposal_id=p_proposal for share;
  if not found then raise exception 'group_buy_settlement_approval_preview_closed'; end if;
  perform 1 from public.group_buy_proposals_v2 where id=p_proposal for update;
  v_review:=public.admin_group_buy_formal_settlement_review_v2(p_proposal);
  if v_review is distinct from p_expected_review then raise exception 'group_buy_negative_balance_review_changed'; end if;
  v_review:=private.group_buy_negative_balance_review_basis_v2(p_proposal,v_review);
  if v_review is null then raise exception 'group_buy_negative_balance_review_changed'; end if;

  select * into v_previous from private.group_buy_negative_balance_reviews_v2
  where proposal_id=p_proposal and review=v_review;
  if found then
    if (v_previous.recorded_by,v_previous.note) is distinct from (v_actor,v_note)
    then raise exception 'group_buy_negative_balance_already_recorded'; end if;
    return v_previous.id;
  end if;

  insert into private.group_buy_negative_balance_reviews_v2(proposal_id,recorded_by,review,note)
  values(p_proposal,v_actor,v_review,v_note) returning id into v_id;
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'staff','group_buy_negative_balance_preview_recorded_v2','group_buy_proposal',p_proposal::text);
  return v_id;
end;
$$;
