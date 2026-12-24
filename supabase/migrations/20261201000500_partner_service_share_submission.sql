create function public.partner_service_share_workspace_v2()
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
          p.approved_points,p.points_review_note,p.created_at
        from public.enterprise_share_plans p
        join public.enterprise_users u on u.enterprise_id=p.enterprise_id and u.user_id=auth.uid()
        where p.resource_type='service' and private.partner_offer_member(p.enterprise_id,false)
        order by p.created_at desc,p.id limit 50
      ) q
    ),'[]'::jsonb)
  );
end;
$$;

create function public.partner_submit_service_share_plan_v2(
  p_operation uuid,p_enterprise uuid,p_title text,p_description text,p_specification text,
  p_year integer,p_quarter integer,p_quantity integer,p_reference_value numeric,p_reference_evidence text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_title text := btrim(coalesce(p_title,''));
  v_description text := btrim(coalesce(p_description,''));
  v_spec text := btrim(coalesce(p_specification,''));
  v_evidence text := btrim(coalesce(p_reference_evidence,''));
begin
  if not private.partner_offer_member(p_enterprise,true) then raise exception 'enterprise_editor_required'; end if;
  if p_operation is null or length(v_title) not between 1 and 180
    or length(v_description) not between 1 and 4000 or length(v_spec) not between 1 and 4000
    or p_year is null or p_year not between 2026 and 2100
    or (p_quarter is not null and p_quarter not between 1 and 4)
    or p_quantity is null or p_quantity<1
    or p_reference_value is null or p_reference_value not between 1 and 9999999999
    or p_reference_value<>trunc(p_reference_value)
    or length(v_evidence) not between 1 and 2000 then raise exception 'invalid_service_share_plan'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('service-share-plan:'||p_operation::text,0));
  if exists (select 1 from public.enterprise_share_plans where id=p_operation) then
    if exists (
      select 1 from public.enterprise_share_plans p
      join public.audit_logs a on a.subject_id=p.id::text and a.subject_type='enterprise_share_plan'
        and a.action='partner_service_share_plan_submitted_v2' and a.actor_user_id=v_actor
      where p.id=p_operation and p.enterprise_id=p_enterprise and p.resource_type='service'
        and p.title=v_title and p.description=v_description and p.specification=v_spec
        and p.period_year=p_year and p.period_quarter is not distinct from p_quarter
        and p.committed_quantity=p_quantity and p.reference_value_twd=p_reference_value
        and p.reference_value_evidence=v_evidence
    ) then return p_operation; end if;
    raise exception 'service_share_plan_request_mismatch';
  end if;

  insert into public.enterprise_share_plans(
    id,enterprise_id,resource_type,title,description,specification,period_year,period_quarter,
    committed_quantity,reference_value_twd,reference_value_evidence
  ) values (
    p_operation,p_enterprise,'service',v_title,v_description,v_spec,p_year,p_quarter,p_quantity,p_reference_value,v_evidence
  );
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'enterprise','partner_service_share_plan_submitted_v2','enterprise_share_plan',p_operation::text);
  return p_operation;
end;
$$;

revoke all on function public.partner_service_share_workspace_v2(),
  public.partner_submit_service_share_plan_v2(uuid,uuid,text,text,text,integer,integer,integer,numeric,text)
  from public,anon,authenticated,service_role;
grant execute on function public.partner_service_share_workspace_v2(),
  public.partner_submit_service_share_plan_v2(uuid,uuid,text,text,text,integer,integer,integer,numeric,text) to authenticated;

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
