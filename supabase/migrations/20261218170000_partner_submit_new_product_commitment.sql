create function public.partner_submit_product_share_v2(
  p_operation uuid,p_enterprise uuid,p_title text,p_description text,p_specification text,
  p_year integer,p_quarter integer,p_quantity integer,p_reference_value numeric,p_reference_evidence text,
  p_evidence text,p_photos text[]
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_title text := btrim(coalesce(p_title,''));
  v_description text := btrim(coalesce(p_description,''));
  v_specification text := btrim(coalesce(p_specification,''));
  v_reference text := btrim(coalesce(p_reference_evidence,''));
  v_evidence text := nullif(btrim(p_evidence),'');
  v_paths text[] := coalesce(p_photos,array[]::text[]);
  v_hash text;
begin
  if v_actor is null or not private.partner_offer_member(p_enterprise,true) then
    raise exception 'enterprise_editor_required';
  end if;
  if p_operation is null or length(v_title) not between 1 and 180
    or length(v_description) not between 1 and 4000 or length(v_specification) not between 1 and 4000
    or p_year is null or p_year not between 2026 and 2100
    or (p_quarter is not null and p_quarter not between 1 and 4)
    or p_quantity is null or p_quantity<1
    or p_reference_value is null or p_reference_value not between 1 and 9999999999
    or trunc(p_reference_value)<>p_reference_value
    or length(v_reference) not between 1 and 2000 or length(v_evidence)>2000
  then raise exception 'invalid_product_share_plan'; end if;
  if cardinality(v_paths)>5 or coalesce(array_ndims(v_paths),1)<>1
    or exists (select 1 from unnest(v_paths) path
      where path is null or path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
        or split_part(path,'/',1)<>v_actor::text)
    or cardinality(v_paths)<>(select count(distinct path) from unnest(v_paths) path)
  then raise exception 'invalid_service_share_photos'; end if;

  v_hash := encode(sha256(convert_to(jsonb_build_array(
    p_enterprise,v_title,v_description,v_specification,p_year,p_quarter,p_quantity,
    trunc(p_reference_value),v_reference,v_evidence,v_paths
  )::text,'UTF8')),'hex');
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-share-submit:'||p_operation::text,0));
  if exists (select 1 from public.enterprise_share_plans where id=p_operation) then
    if exists (
      select 1 from public.enterprise_share_plans p
      join public.audit_logs a on a.subject_type='enterprise_share_plan' and a.subject_id=p.id::text
      where p.id=p_operation and p.enterprise_id=p_enterprise and a.actor_user_id=v_actor
        and a.action='partner_product_share_submitted_v2' and a.note=v_hash
    ) then return p_operation; end if;
    raise exception 'product_share_plan_request_mismatch';
  end if;

  if exists (select 1 from unnest(v_paths) path
    where not exists (select 1 from storage.objects o where o.bucket_id='service-share-photos' and o.name=path)
       or exists (select 1 from public.enterprise_share_plan_images i where i.storage_path=path))
  then raise exception 'invalid_service_share_photos'; end if;

  insert into public.enterprise_share_plans(
    id,enterprise_id,resource_type,title,description,specification,period_year,period_quarter,
    committed_quantity,reference_value_twd,reference_value_evidence,product_evidence
  ) values (
    p_operation,p_enterprise,'product',v_title,v_description,v_specification,p_year,p_quarter,
    p_quantity,p_reference_value,v_reference,v_evidence
  );
  insert into public.enterprise_share_plan_images(plan_id,storage_path,display_order)
    select p_operation,path,ord::smallint from unnest(v_paths) with ordinality as photos(path,ord);
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id,note)
    values(v_actor,'enterprise','partner_product_share_submitted_v2','enterprise_share_plan',p_operation::text,v_hash);
  return p_operation;
end;
$$;

revoke all on function public.partner_submit_product_share_v2(uuid,uuid,text,text,text,integer,integer,integer,numeric,text,text,text[])
  from public,anon,authenticated,service_role;
grant execute on function public.partner_submit_product_share_v2(uuid,uuid,text,text,text,integer,integer,integer,numeric,text,text,text[])
  to authenticated;
