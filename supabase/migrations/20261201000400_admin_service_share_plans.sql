-- Internal administration of commitments and point decisions. No inventory writes.
create function private.service_share_point_suggestion_v2(p_value numeric)
returns table(policy_id uuid, points_per_twd integer, rounding_increment integer, suggested_points integer)
language sql stable set search_path=''
as $$
  select p.id,p.points_per_twd,p.rounding_increment,
    case when s.points between 1 and 2147483647 then s.points::integer end
  from public.enterprise_share_points_policies p
  cross join lateral (
    select ceil(p_value * p.points_per_twd / p.rounding_increment) * p.rounding_increment as points
  ) s
  where p.effective_from<=now() and (p.effective_until is null or p.effective_until>now())
  order by p.effective_from desc limit 1
$$;
revoke all on function private.service_share_point_suggestion_v2(numeric) from public,anon,authenticated,service_role;

create function public.admin_service_share_plan_queue_v2(p_enterprise_search text default '')
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;

  return jsonb_build_object(
    'enterprises',coalesce((
      select jsonb_agg(to_jsonb(e)) from (
        select ent.id,coalesce(ent.display_name,ent.legal_name) as name
        from public.enterprises ent
        where ent.status='approved'
          and strpos(lower(coalesce(ent.display_name,ent.legal_name)||' '||ent.legal_name||' '||ent.tax_id),
                     lower(btrim(coalesce(p_enterprise_search,''))))>0
        order by name,ent.id limit 50
      ) e
    ),'[]'::jsonb),
    'plans',coalesce((
      select jsonb_agg(to_jsonb(q)) from (
        select p.id,p.title,p.description,p.period_year,p.period_quarter,p.committed_quantity,
          coalesce(e.display_name,e.legal_name) as enterprise_name,
          p.reference_value_twd,p.reference_value_evidence,s.policy_id,s.points_per_twd,
          s.rounding_increment,s.suggested_points
        from public.enterprise_share_plans p
        join public.enterprises e on e.id=p.enterprise_id
        left join lateral private.service_share_point_suggestion_v2(p.reference_value_twd) s on true
        where p.resource_type='service' and p.status='proposed'
        order by p.created_at desc,p.id limit 50
      ) q
    ),'[]'::jsonb)
  );
end;
$$;

create function public.admin_create_service_share_plan_v2(
  p_operation uuid,p_enterprise uuid,p_title text,p_description text,p_year integer,
  p_quarter integer,p_quantity integer,p_reference_value numeric,p_reference_evidence text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_title text := btrim(coalesce(p_title,''));
  v_description text := btrim(coalesce(p_description,''));
  v_evidence text := btrim(coalesce(p_reference_evidence,''));
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_operation is null or p_enterprise is null or length(v_title) not between 1 and 180
    or length(v_description) not between 1 and 4000
    or p_year is null or p_year not between 2026 and 2100
    or (p_quarter is not null and p_quarter not between 1 and 4)
    or p_quantity is null or p_quantity<1
    or p_reference_value is null or p_reference_value not between 1 and 9999999999
    or p_reference_value<>trunc(p_reference_value)
    or length(v_evidence) not between 1 and 2000 then
    raise exception 'invalid_service_share_plan';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('service-share-plan:'||p_operation::text,0));
  if exists (select 1 from public.enterprise_share_plans where id=p_operation) then
    if exists (
      select 1 from public.enterprise_share_plans p
      join public.audit_logs a on a.subject_id=p.id::text and a.subject_type='enterprise_share_plan'
        and a.action='service_share_plan_created_v2' and a.actor_user_id=v_actor
      where p.id=p_operation and p.resource_type='service' and p.enterprise_id=p_enterprise
        and p.title=v_title and p.description=v_description and p.period_year=p_year
        and p.period_quarter is not distinct from p_quarter and p.committed_quantity=p_quantity
        and p.reference_value_twd=p_reference_value and p.reference_value_evidence=v_evidence
    ) then return p_operation; end if;
    raise exception 'service_share_plan_request_mismatch';
  end if;
  perform 1 from public.enterprises where id=p_enterprise and status='approved' for share;
  if not found then raise exception 'service_share_enterprise_not_eligible'; end if;
  insert into public.enterprise_share_plans(
    id,enterprise_id,resource_type,title,description,period_year,period_quarter,
    committed_quantity,reference_value_twd,reference_value_evidence
  ) values (
    p_operation,p_enterprise,'service',v_title,v_description,p_year,p_quarter,p_quantity,p_reference_value,v_evidence
  );
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'admin','service_share_plan_created_v2','enterprise_share_plan',p_operation::text);
  return p_operation;
end;
$$;

create function public.admin_review_service_share_plan_v2(
  p_plan uuid,p_operation uuid,p_decision text,p_points integer,p_note text,
  p_expected_policy uuid,p_expected_suggestion integer
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note,'')),'');
  v_plan public.enterprise_share_plans%rowtype;
  v_previous public.enterprise_share_points_reviews%rowtype;
  v_policy uuid;
  v_suggestion integer;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_operation is null or p_decision is null or p_decision not in ('approved','rejected')
     or length(v_note)>2000
     or (p_decision='approved' and (p_points is null or p_points<=0))
     or (p_decision='rejected' and (p_points is not null or v_note is null)) then
    raise exception 'invalid_service_share_review';
  end if;
  select * into v_plan from public.enterprise_share_plans where id=p_plan and resource_type='service' for update;
  if not found then raise exception 'service_share_plan_not_reviewable'; end if;
  select * into v_previous from public.enterprise_share_points_reviews where id=p_operation;
  if found then
    if v_previous.plan_id=p_plan and v_previous.reviewer_user_id=v_actor and v_previous.decision=p_decision
       and v_previous.approved_points is not distinct from p_points
       and v_previous.adjustment_reason is not distinct from v_note
       and v_previous.policy_id is not distinct from p_expected_policy
       and v_previous.suggested_points is not distinct from p_expected_suggestion then
      return p_operation;
    end if;
    raise exception 'service_share_review_request_mismatch';
  end if;
  if v_plan.status<>'proposed' then raise exception 'service_share_plan_not_reviewable'; end if;
  select policy_id,suggested_points into v_policy,v_suggestion
    from private.service_share_point_suggestion_v2(v_plan.reference_value_twd);
  if v_policy is distinct from p_expected_policy or v_suggestion is distinct from p_expected_suggestion then
    raise exception 'service_share_suggestion_changed';
  end if;
  if p_decision='approved' and p_points is distinct from v_suggestion and v_note is null then
    raise exception 'service_share_review_reason_required';
  end if;
  insert into public.enterprise_share_points_reviews(
    id,plan_id,policy_id,reference_value_twd,suggested_points,approved_points,adjustment_reason,decision,reviewer_user_id
  ) values (
    p_operation,p_plan,v_policy,v_plan.reference_value_twd,v_suggestion,p_points,v_note,p_decision,v_actor
  );
  update public.enterprise_share_plans set
    status=case when p_decision='approved' then 'accepted' else 'withdrawn' end,
    suggested_points=v_suggestion,approved_points=p_points,points_review_note=v_note,updated_at=now()
  where id=p_plan;
  return p_operation;
end;
$$;

revoke all on function public.admin_service_share_plan_queue_v2(text),
  public.admin_create_service_share_plan_v2(uuid,uuid,text,text,integer,integer,integer,numeric,text),
  public.admin_review_service_share_plan_v2(uuid,uuid,text,integer,text,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_service_share_plan_queue_v2(text),
  public.admin_create_service_share_plan_v2(uuid,uuid,text,text,integer,integer,integer,numeric,text),
  public.admin_review_service_share_plan_v2(uuid,uuid,text,integer,text,uuid,integer) to authenticated;
