create or replace function public.admin_request_service_share_supplement_v2(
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
    where id=p_plan and resource_type in ('product','service') for update;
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

create or replace function public.partner_resubmit_service_share_plan_v2(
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
    where id=p_plan and resource_type in ('product','service') for update;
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

create or replace function public.partner_resubmit_service_share_with_photos_v2(
  p_plan uuid,p_request uuid,p_operation uuid,p_content text,p_photos text[]
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_paths text[] := coalesce(p_photos,array[]::text[]);
  v_existing boolean;
  v_last_order integer;
begin
  perform 1 from public.enterprise_share_plans p where p.id=p_plan and p.resource_type in ('product','service')
    and private.partner_offer_member(p.enterprise_id,true) for update;
  if not found then raise exception 'enterprise_editor_required'; end if;
  if cardinality(v_paths)>5 or coalesce(array_ndims(v_paths),1)<>1 or exists (
    select 1 from unnest(v_paths) path
      where path is null or path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
        or split_part(path,'/',1)<>v_actor::text
  ) or cardinality(v_paths)<>(select count(distinct path) from unnest(v_paths) path)
  then raise exception 'invalid_service_share_photos'; end if;

  select exists(select 1 from private.service_share_supplement_history_v2
    where id=p_operation and plan_id=p_plan) into v_existing;
  perform public.partner_resubmit_service_share_plan_v2(p_plan,p_request,p_operation,p_content);
  if v_existing then
    if v_paths is distinct from array(
      select storage_path from public.enterprise_share_plan_images
      where supplement_id=p_operation order by display_order
    ) then raise exception 'service_share_supplement_photo_mismatch'; end if;
    return p_operation;
  end if;

  select coalesce(max(display_order),0) into v_last_order
    from public.enterprise_share_plan_images where plan_id=p_plan;
  if v_last_order+cardinality(v_paths)>5 then raise exception 'service_share_photo_limit'; end if;
  if exists (
    select 1 from unnest(v_paths) path
    where not exists(select 1 from storage.objects o where o.bucket_id='service-share-photos' and o.name=path)
       or exists(select 1 from public.enterprise_share_plan_images i where i.storage_path=path)
  ) then raise exception 'invalid_service_share_photos'; end if;

  insert into public.enterprise_share_plan_images(plan_id,storage_path,display_order,supplement_id)
    select p_plan,path,(v_last_order+ord)::smallint,p_operation
    from unnest(v_paths) with ordinality as photos(path,ord);
  return p_operation;
end;
$$;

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
      select jsonb_agg(to_jsonb(q) order by (q.status='needs_info') desc,q.created_at desc,q.id) from (
        select p.id,p.enterprise_id,p.resource_type,p.title,p.period_year,p.period_quarter,p.committed_quantity,p.status,
          p.approved_points,p.points_review_note,p.supplement_request_id,p.created_at
        from public.enterprise_share_plans p
        join public.enterprise_users u on u.enterprise_id=p.enterprise_id and u.user_id=auth.uid()
        where p.resource_type in ('product','service') and private.partner_offer_member(p.enterprise_id,false)
        order by (p.status='needs_info') desc,p.created_at desc,p.id limit 50
      ) q
    ),'[]'::jsonb)
  );
end;
$$;
