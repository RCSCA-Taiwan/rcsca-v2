create policy "registration product photo upload" on storage.objects for insert to authenticated
with check (
  bucket_id='service-share-photos'
  and name ~ '^[0-9a-f-]{36}/registration-product/[0-9a-f-]{36}[.]jpg$'
  and split_part(name,'/',1)=auth.uid()::text
  and private.can_upload_registration_service_photo()
);

create function private.registration_product_photo_readable(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
  select (private.is_admin('enterprise_reviewer') or private.is_admin('admin')) and exists (
    select 1 from public.enterprise_applications a where (a.product_commitment->'photos') ? p_path
  )
$$;
revoke all on function private.registration_product_photo_readable(text) from public,anon,authenticated,service_role;
grant execute on function private.registration_product_photo_readable(text) to authenticated;

create policy "registration product photo review" on storage.objects for select to authenticated
using (
  bucket_id='service-share-photos' and name ~ '^[0-9a-f-]{36}/registration-product/[0-9a-f-]{36}[.]jpg$'
  and private.registration_product_photo_readable(name)
);

create or replace function private.submit_enterprise_registration(p_details jsonb,p_request uuid,p_application uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); category public.network_categories%rowtype; codes text[]; consent boolean; summary text; fingerprint text; existing public.enterprise_applications%rowtype; result uuid; stripped jsonb; commitment jsonb; product jsonb; photos jsonb; product_photos jsonb;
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
 product_photos:=coalesce(product->'photos','[]'::jsonb);
 if jsonb_typeof(product_photos) is distinct from 'array' then raise exception 'invalid_product_share_photos'; end if;
 if jsonb_array_length(product_photos)>5
   or jsonb_array_length(product_photos)<>(select count(distinct value) from jsonb_array_elements(product_photos))
   or exists (
     select 1 from jsonb_array_elements(product_photos) item
     where jsonb_typeof(item)<>'string' or (item#>>'{}') !~ '^[0-9a-f-]{36}/registration-product/[0-9a-f-]{36}[.]jpg$'
       or split_part(item#>>'{}','/',1)<>actor::text
       or not exists (select 1 from storage.objects o where o.bucket_id='service-share-photos' and o.name=(item#>>'{}'))
   ) then raise exception 'invalid_product_share_photos'; end if;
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
 if exists (
   select 1 from public.enterprise_applications a
   where a.id<>result and exists (
     select 1 from jsonb_array_elements_text(product_photos) path
     where (a.product_commitment->'photos') ? path
   )
 ) then raise exception 'invalid_product_share_photos'; end if;
 update public.enterprise_applications set product_commitment=case when product is not null then jsonb_build_object(
   'title',btrim(product->>'title'),'description',btrim(product->>'description'),
   'year',(product->>'year')::integer,'quarter',(product->>'quarter')::integer,
   'quantity',(product->>'quantity')::integer,'photos',product_photos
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
    ) on conflict (registration_application_id,resource_type) do nothing returning id into v_plan;
    if v_plan is not null then
      insert into public.enterprise_share_plan_images(plan_id,storage_path,display_order)
      select v_plan,path,ord::smallint
      from jsonb_array_elements_text(coalesce(new.product_commitment->'photos','[]'::jsonb))
        with ordinality as photos(path,ord);
    end if;
  end if;
  return new;
end;
$$;
