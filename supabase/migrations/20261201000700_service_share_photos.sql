insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('service-share-photos','service-share-photos',false,2097152,array['image/jpeg']);

create function private.service_share_photo_readable(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
  select auth.uid() is not null and (
    split_part(p_path,'/',1)=auth.uid()::text
    or exists (
      select 1 from public.enterprise_share_plan_images i
      join public.enterprise_share_plans p on p.id=i.plan_id
      where i.storage_path=p_path
        and (private.is_admin('admin') or private.partner_offer_member(p.enterprise_id,false))
    )
  )
$$;
revoke all on function private.service_share_photo_readable(text) from public,anon;
grant execute on function private.service_share_photo_readable(text) to authenticated;

create policy "service share photo read" on storage.objects for select to authenticated
using (bucket_id='service-share-photos' and private.service_share_photo_readable(name));

create policy "service share photo upload" on storage.objects for insert to authenticated
with check (
  bucket_id='service-share-photos'
  and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
  and split_part(name,'/',1)=auth.uid()::text
  and exists (select 1 from public.enterprise_users u
    where u.user_id=auth.uid() and private.partner_offer_member(u.enterprise_id,true))
);

create function public.partner_submit_service_share_with_photos_v2(
  p_operation uuid,p_enterprise uuid,p_title text,p_description text,p_specification text,
  p_year integer,p_quarter integer,p_quantity integer,p_reference_value numeric,p_reference_evidence text,
  p_photos text[]
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_existing boolean;
  v_paths text[] := coalesce(p_photos,array[]::text[]);
begin
  if not private.partner_offer_member(p_enterprise,true) then raise exception 'enterprise_editor_required'; end if;
  if p_operation is null or cardinality(v_paths)>5 or coalesce(array_ndims(v_paths),1)<>1
     or exists (
       select 1 from unnest(v_paths) path
       where path is null or path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
         or split_part(path,'/',1)<>v_actor::text
     )
     or cardinality(v_paths)<>(select count(distinct path) from unnest(v_paths) path)
  then raise exception 'invalid_service_share_photos'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('service-share-plan:'||p_operation::text,0));
  select exists(select 1 from public.enterprise_share_plans where id=p_operation) into v_existing;
  perform public.partner_submit_service_share_plan_v2(
    p_operation,p_enterprise,p_title,p_description,p_specification,p_year,p_quarter,p_quantity,
    p_reference_value,p_reference_evidence
  );

  if v_existing then
    if v_paths is distinct from array(
      select storage_path from public.enterprise_share_plan_images
      where plan_id=p_operation order by display_order
    ) then raise exception 'service_share_plan_request_mismatch'; end if;
    return p_operation;
  end if;

  if exists (
    select 1 from unnest(v_paths) path
    where not exists (select 1 from storage.objects o where o.bucket_id='service-share-photos' and o.name=path)
       or exists (select 1 from public.enterprise_share_plan_images i where i.storage_path=path)
  ) then raise exception 'invalid_service_share_photos'; end if;

  insert into public.enterprise_share_plan_images(plan_id,storage_path,display_order)
    select p_operation,path,ord::smallint from unnest(v_paths) with ordinality as photos(path,ord);
  return p_operation;
end;
$$;

create function public.service_share_photo_paths_v2(p_plan uuid)
returns text[] language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.enterprise_share_plans p where p.id=p_plan
    and (private.is_admin('admin') or private.partner_offer_member(p.enterprise_id,false))
  ) then raise exception 'service_share_photo_access_required'; end if;
  return array(select storage_path from public.enterprise_share_plan_images where plan_id=p_plan order by display_order);
end;
$$;

-- All new submissions go through the same atomic check, including empty photo lists.
revoke all on function public.partner_submit_service_share_plan_v2(uuid,uuid,text,text,text,integer,integer,integer,numeric,text)
  from public,anon,authenticated,service_role;
revoke all on function public.partner_submit_service_share_with_photos_v2(uuid,uuid,text,text,text,integer,integer,integer,numeric,text,text[]),
  public.service_share_photo_paths_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.partner_submit_service_share_with_photos_v2(uuid,uuid,text,text,text,integer,integer,integer,numeric,text,text[]),
  public.service_share_photo_paths_v2(uuid) to authenticated;
