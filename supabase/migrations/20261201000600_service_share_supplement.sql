alter table public.enterprise_share_plans
  drop constraint enterprise_share_plans_status_check,
  add constraint enterprise_share_plans_status_check
    check (status in ('proposed','needs_info','accepted','completed','withdrawn')),
  add column supplement_request_id uuid references public.enterprise_share_points_reviews(id),
  add column supplement_text text;

create function public.admin_request_service_share_supplement_v2(
  p_plan uuid, p_operation uuid, p_expected_updated_at timestamptz, p_note text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_note text := btrim(coalesce(p_note,''));
  v_plan public.enterprise_share_plans%rowtype;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_operation is null or length(v_note) not between 1 and 2000 then
    raise exception 'invalid_service_supplement';
  end if;
  select * into v_plan from public.enterprise_share_plans
    where id=p_plan and resource_type='service' for update;
  if not found then raise exception 'service_share_plan_not_reviewable'; end if;
  if exists (select 1 from public.enterprise_share_points_reviews
    where id=p_operation and plan_id=p_plan and reviewer_user_id=v_actor
      and decision='needs_info' and adjustment_reason=v_note) then return p_operation; end if;
  if v_plan.status<>'proposed' or v_plan.updated_at is distinct from p_expected_updated_at then
    raise exception 'service_share_plan_changed';
  end if;

  insert into public.enterprise_share_points_reviews(
    id,plan_id,reference_value_twd,adjustment_reason,decision,reviewer_user_id
  ) values (p_operation,p_plan,v_plan.reference_value_twd,v_note,'needs_info',v_actor);
  update public.enterprise_share_plans
  set status='needs_info',points_review_note=v_note,supplement_request_id=p_operation,updated_at=clock_timestamp()
  where id=p_plan;
  return p_operation;
end;
$$;

create table private.service_share_supplement_history_v2 (
  id uuid primary key,
  plan_id uuid not null references public.enterprise_share_plans(id),
  request_id uuid not null unique references public.enterprise_share_points_reviews(id),
  actor_id uuid not null references auth.users(id),
  content text not null,
  submitted_at timestamptz not null default now()
);
alter table private.service_share_supplement_history_v2 enable row level security;
revoke all on private.service_share_supplement_history_v2 from public,anon,authenticated,service_role;

create function public.partner_resubmit_service_share_plan_v2(
  p_plan uuid, p_request uuid, p_operation uuid, p_content text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_content text := btrim(coalesce(p_content,''));
  v_plan public.enterprise_share_plans%rowtype;
begin
  if p_request is null or p_operation is null or length(v_content) not between 1 and 4000 then
    raise exception 'invalid_service_supplement';
  end if;
  select * into v_plan from public.enterprise_share_plans
    where id=p_plan and resource_type='service' for update;
  if not found or not private.partner_offer_member(v_plan.enterprise_id,true) then
    raise exception 'enterprise_editor_required';
  end if;
  if exists (select 1 from private.service_share_supplement_history_v2
    where id=p_operation and plan_id=p_plan and request_id=p_request and actor_id=v_actor and content=v_content)
  then return p_operation; end if;
  if v_plan.status<>'needs_info' or v_plan.supplement_request_id is distinct from p_request then
    raise exception 'service_share_plan_changed';
  end if;
  insert into private.service_share_supplement_history_v2(id,plan_id,request_id,actor_id,content)
  values(p_operation,p_plan,p_request,v_actor,v_content);
  update public.enterprise_share_plans
  set status='proposed',supplement_text=v_content,updated_at=clock_timestamp()
  where id=p_plan;
  return p_operation;
end;
$$;

-- Reviewers must confirm the same plan version they saw in the queue.
create function public.admin_review_service_share_plan_version_v2(
  p_plan uuid,p_operation uuid,p_decision text,p_points integer,p_note text,
  p_expected_policy uuid,p_expected_suggestion integer,p_expected_updated_at timestamptz
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_updated_at timestamptz;
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  select updated_at into v_updated_at from public.enterprise_share_plans
    where id=p_plan and resource_type='service' for update;
  if not found then raise exception 'service_share_plan_not_reviewable'; end if;
  if v_updated_at is distinct from p_expected_updated_at and not exists (
    select 1 from public.enterprise_share_points_reviews where id=p_operation and plan_id=p_plan
  ) then raise exception 'service_share_plan_changed'; end if;
  return public.admin_review_service_share_plan_v2(
    p_plan,p_operation,p_decision,p_points,p_note,p_expected_policy,p_expected_suggestion
  );
end;
$$;

revoke all on function public.admin_review_service_share_plan_v2(uuid,uuid,text,integer,text,uuid,integer)
  from public,anon,authenticated,service_role;
revoke all on function public.admin_request_service_share_supplement_v2(uuid,uuid,timestamptz,text),
  public.partner_resubmit_service_share_plan_v2(uuid,uuid,uuid,text),
  public.admin_review_service_share_plan_version_v2(uuid,uuid,text,integer,text,uuid,integer,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_request_service_share_supplement_v2(uuid,uuid,timestamptz,text),
  public.partner_resubmit_service_share_plan_v2(uuid,uuid,uuid,text),
  public.admin_review_service_share_plan_version_v2(uuid,uuid,text,integer,text,uuid,integer,timestamptz)
  to authenticated;

create or replace function public.partner_service_share_workspace_v2()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null then raise exception 'login_required'; end if;
  return jsonb_build_object(
    'enterprises',coalesce((
      select jsonb_agg(jsonb_build_object('id',e.id,'name',coalesce(e.display_name,e.legal_name),
        'can_submit',private.partner_offer_member(e.id,true)) order by e.legal_name,e.id)
      from public.enterprises e
      join public.enterprise_users u on u.enterprise_id=e.id and u.user_id=auth.uid()
      where private.partner_offer_member(e.id,false)
    ),'[]'::jsonb),
    'plans',coalesce((
      select jsonb_agg(to_jsonb(q) order by q.created_at desc,q.id) from (
        select p.id,p.enterprise_id,p.title,p.period_year,p.period_quarter,p.committed_quantity,p.status,
          p.approved_points,p.points_review_note,p.supplement_request_id,p.created_at
        from public.enterprise_share_plans p
        join public.enterprise_users u on u.enterprise_id=p.enterprise_id and u.user_id=auth.uid()
        where p.resource_type='service' and private.partner_offer_member(p.enterprise_id,false)
        order by p.created_at desc,p.id limit 50
      ) q
    ),'[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_service_share_plan_queue_v2(p_enterprise_search text default '')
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
        select p.id,p.title,p.description,p.specification,p.period_year,p.period_quarter,p.committed_quantity,
          coalesce(e.display_name,e.legal_name) as enterprise_name,
          p.reference_value_twd,p.reference_value_evidence,p.supplement_text,p.updated_at,s.policy_id,s.points_per_twd,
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
