alter table public.enterprise_share_plan_images
  add column supplement_id uuid references private.service_share_supplement_history_v2(id);
create index enterprise_share_plan_images_supplement_idx
  on public.enterprise_share_plan_images(supplement_id) where supplement_id is not null;

create function public.partner_resubmit_service_share_with_photos_v2(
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
  perform 1 from public.enterprise_share_plans p where p.id=p_plan and p.resource_type='service'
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

revoke all on function public.partner_resubmit_service_share_plan_v2(uuid,uuid,uuid,text),
  public.partner_resubmit_service_share_with_photos_v2(uuid,uuid,uuid,text,text[])
  from public,anon,authenticated,service_role;
grant execute on function public.partner_resubmit_service_share_with_photos_v2(uuid,uuid,uuid,text,text[]) to authenticated;
