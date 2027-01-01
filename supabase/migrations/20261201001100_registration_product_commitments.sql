alter table public.enterprise_applications add column product_commitment jsonb;
alter table public.enterprise_share_plans
  drop constraint enterprise_share_plans_registration_application_id_key,
  add unique (registration_application_id,resource_type);

create or replace function private.submit_enterprise_registration(p_details jsonb,p_request uuid,p_application uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); category public.network_categories%rowtype; codes text[]; consent boolean; summary text; fingerprint text; existing public.enterprise_applications%rowtype; result uuid; stripped jsonb; commitment jsonb; product jsonb; photos jsonb;
begin
 if actor is null then raise exception 'authentication_required';end if;
 if p_details is null or jsonb_typeof(p_details)<>'object' or octet_length(p_details::text)>20000 or p_request is null then raise exception 'invalid_registration';end if;
 product:=p_details->'product_commitment';
 if product is not null and (
   jsonb_typeof(product) is distinct from 'object'
   or coalesce(p_details->>'contribution_kind','') not in ('product','both')
   or jsonb_typeof(product->'title') is distinct from 'string'
   or length(btrim(product->>'title')) not between 1 and 180
   or jsonb_typeof(product->'description') is distinct from 'string'
   or length(btrim(product->>'description')) not between 1 and 3000
   or coalesce(product->>'year','') !~ '^(202[6-9]|20[3-9][0-9]|2100)$'
   or (product->>'quarter' is not null and product->>'quarter' !~ '^[1-4]$')
   or coalesce(product->>'quantity','') !~ '^[1-9][0-9]{0,8}$'
 ) then raise exception 'invalid_product_commitment'; end if;
 commitment:=p_details->'service_commitment';
 if commitment is not null and (
   jsonb_typeof(commitment) is distinct from 'object'
   or coalesce(p_details->>'contribution_kind','') not in ('service','both')
   or jsonb_typeof(commitment->'title') is distinct from 'string'
   or length(btrim(commitment->>'title')) not between 1 and 180
   or jsonb_typeof(commitment->'description') is distinct from 'string'
   or length(btrim(commitment->>'description')) not between 1 and 3000
   or coalesce(commitment->>'year','') !~ '^(202[6-9]|20[3-9][0-9]|2100)$'
   or (commitment->>'quarter' is not null and commitment->>'quarter' !~ '^[1-4]$')
   or coalesce(commitment->>'quantity','') !~ '^[1-9][0-9]{0,8}$'
 ) then raise exception 'invalid_service_commitment'; end if;
 photos:=coalesce(commitment->'photos','[]'::jsonb);
 if jsonb_typeof(photos) is distinct from 'array' then raise exception 'invalid_service_share_photos'; end if;
 if jsonb_array_length(photos)>5 or jsonb_array_length(photos)<>(select count(distinct value) from jsonb_array_elements(photos))
   or exists (
     select 1 from jsonb_array_elements(photos) item
     where jsonb_typeof(item)<>'string' or (item#>>'{}') !~ '^[0-9a-f-]{36}/registration/[0-9a-f-]{36}[.]jpg$'
       or split_part(item#>>'{}','/',1)<>actor::text
       or not exists (select 1 from storage.objects o where o.bucket_id='service-share-photos' and o.name=(item#>>'{}'))
   ) then raise exception 'invalid_service_share_photos'; end if;
 if jsonb_typeof(p_details->'industry_code') is distinct from 'string' then raise exception 'industry_category_required';end if;
 select * into category from public.network_categories where code=p_details->>'industry_code';
 if not found then raise exception 'invalid_industry_category';end if;
 if p_details ? 'professional_codes' then
  if jsonb_typeof(p_details->'professional_codes')<>'array' then raise exception 'invalid_professional_categories';end if;
  if jsonb_array_length(p_details->'professional_codes')>8 or exists(select 1 from jsonb_array_elements(p_details->'professional_codes') value where jsonb_typeof(value)<>'string') then raise exception 'invalid_professional_categories';end if;
 end if;
 select coalesce(array_agg(distinct value order by value),'{}') into codes from jsonb_array_elements_text(coalesce(p_details->'professional_codes','[]')) value where value<>category.code;
 if exists(select 1 from unnest(codes) as item(value) where not exists(select 1 from public.network_categories c where c.code=item.value)) then raise exception 'invalid_professional_categories';end if;
 if p_details ? 'network_public_consent' and jsonb_typeof(p_details->'network_public_consent')<>'boolean' then raise exception 'invalid_public_consent';end if;
 if p_details ? 'network_public_description' and jsonb_typeof(p_details->'network_public_description')<>'string' then raise exception 'invalid_public_description';end if;
 consent:=coalesce((p_details->>'network_public_consent')::boolean,false);summary:=nullif(btrim(p_details->>'network_public_description'),'');
 if length(summary)>500 or (consent and summary is null) then raise exception 'public_description_required';end if;
 fingerprint:=md5(p_details::text||coalesce(p_application::text,''));
 perform pg_advisory_xact_lock(hashtextextended('enterprise-registration:'||actor::text,0));
 select * into existing from public.enterprise_applications where registration_key=p_request for update;
 if found and (existing.requester_user_id<>actor or existing.classification_hash is distinct from fingerprint) then raise exception 'request_conflict';end if;
 stripped:=(p_details-array['industry_code','professional_codes','network_public_consent','network_public_description','service_commitment','product_commitment'])||jsonb_build_object('industry',category.group_label||'／'||category.label);
 result:=private.submit_enterprise_registration_base(stripped,p_request,p_application);
 if existing.id is not null then return result;end if;
 if exists (
   select 1 from public.enterprise_applications a
   where a.id<>result and exists (
     select 1 from jsonb_array_elements_text(photos) path
     where (a.service_commitment->'photos') ? path
   )
 ) then raise exception 'invalid_service_share_photos'; end if;
 update public.enterprise_applications set product_commitment=case when product is not null then jsonb_build_object(
   'title',btrim(product->>'title'),'description',btrim(product->>'description'),
   'year',(product->>'year')::integer,'quarter',(product->>'quarter')::integer,
   'quantity',(product->>'quantity')::integer
 ) end,service_commitment=case when commitment is not null then jsonb_build_object(
   'title',btrim(commitment->>'title'),'description',btrim(commitment->>'description'),
   'year',(commitment->>'year')::integer,'quarter',(commitment->>'quarter')::integer,
   'quantity',(commitment->>'quantity')::integer,'photos',photos
 ) end,industry_code=category.code,professional_codes=codes,network_public_consent=consent,network_public_description=summary,classification_hash=fingerprint where id=result;
 return result;
end;$$;

create or replace function private.create_registration_service_commitment()
returns trigger language plpgsql security definer set search_path=''
as $$
declare v_plan uuid;
begin
  if new.status='approved' and new.enterprise_id is not null
    and new.service_commitment is not null
    and (old.status is distinct from new.status or old.enterprise_id is distinct from new.enterprise_id)
  then
    insert into public.enterprise_share_plans(
      enterprise_id,registration_application_id,resource_type,title,description,period_year,period_quarter,committed_quantity
    ) values (
      new.enterprise_id,new.id,'service',btrim(new.service_commitment->>'title'),
      btrim(new.service_commitment->>'description'),(new.service_commitment->>'year')::integer,
      (new.service_commitment->>'quarter')::integer,(new.service_commitment->>'quantity')::integer
    ) on conflict (registration_application_id,resource_type) do nothing returning id into v_plan;
    if v_plan is not null then
      insert into public.enterprise_share_plan_images(plan_id,storage_path,display_order)
      select v_plan,path,ord::smallint
      from jsonb_array_elements_text(coalesce(new.service_commitment->'photos','[]'::jsonb))
        with ordinality as photos(path,ord);
    end if;
  end if;
  if new.status='approved' and new.enterprise_id is not null
    and new.product_commitment is not null
    and (old.status is distinct from new.status or old.enterprise_id is distinct from new.enterprise_id)
  then
    insert into public.enterprise_share_plans(
      enterprise_id,registration_application_id,resource_type,title,description,period_year,period_quarter,committed_quantity
    ) values (
      new.enterprise_id,new.id,'product',new.product_commitment->>'title',new.product_commitment->>'description',
      (new.product_commitment->>'year')::integer,(new.product_commitment->>'quarter')::integer,
      (new.product_commitment->>'quantity')::integer
    ) on conflict (registration_application_id,resource_type) do nothing;
  end if;
  return new;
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
        select p.id,p.resource_type,p.title,p.description,p.specification,p.period_year,p.period_quarter,p.committed_quantity,
          coalesce(e.display_name,e.legal_name) as enterprise_name,
          p.reference_value_twd,p.reference_value_evidence,p.supplement_text,p.updated_at,s.policy_id,s.points_per_twd,
          s.rounding_increment,s.suggested_points
        from public.enterprise_share_plans p
        join public.enterprises e on e.id=p.enterprise_id
        left join lateral private.service_share_point_suggestion_v2(p.reference_value_twd) s on true
        where p.resource_type in ('product','service') and p.status='proposed'
        order by p.created_at desc,p.id limit 50
      ) q
    ),'[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_review_service_share_plan_v2(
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
  select * into v_plan from public.enterprise_share_plans where id=p_plan and resource_type in ('product','service') for update;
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

create or replace function public.admin_review_service_share_plan_version_v2(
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
    where id=p_plan and resource_type in ('product','service') for update;
  if not found then raise exception 'service_share_plan_not_reviewable'; end if;
  if v_updated_at is distinct from p_expected_updated_at and not exists (
    select 1 from public.enterprise_share_points_reviews where id=p_operation and plan_id=p_plan
  ) then raise exception 'service_share_plan_changed'; end if;
  return public.admin_review_service_share_plan_v2(
    p_plan,p_operation,p_decision,p_points,p_note,p_expected_policy,p_expected_suggestion
  );
end;
$$;
