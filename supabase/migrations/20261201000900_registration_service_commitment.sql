alter table public.enterprise_applications add column service_commitment jsonb;
alter table public.enterprise_share_plans
  add column registration_application_id uuid unique references public.enterprise_applications(id);

create or replace function private.submit_enterprise_registration(p_details jsonb,p_request uuid,p_application uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); category public.network_categories%rowtype; codes text[]; consent boolean; summary text; fingerprint text; existing public.enterprise_applications%rowtype; result uuid; stripped jsonb; commitment jsonb;
begin
 if actor is null then raise exception 'authentication_required';end if;
 if p_details is null or jsonb_typeof(p_details)<>'object' or octet_length(p_details::text)>20000 or p_request is null then raise exception 'invalid_registration';end if;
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
 stripped:=(p_details-array['industry_code','professional_codes','network_public_consent','network_public_description','service_commitment'])||jsonb_build_object('industry',category.group_label||'／'||category.label);
 result:=private.submit_enterprise_registration_base(stripped,p_request,p_application);
 if existing.id is not null then return result;end if;
 update public.enterprise_applications set service_commitment=case when commitment is not null then jsonb_build_object(
   'title',btrim(commitment->>'title'),'description',btrim(commitment->>'description'),
   'year',(commitment->>'year')::integer,'quarter',(commitment->>'quarter')::integer,
   'quantity',(commitment->>'quantity')::integer
 ) end,industry_code=category.code,professional_codes=codes,network_public_consent=consent,network_public_description=summary,classification_hash=fingerprint where id=result;
 return result;
end;$$;

create function private.create_registration_service_commitment()
returns trigger language plpgsql security definer set search_path=''
as $$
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
    ) on conflict (registration_application_id) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function private.create_registration_service_commitment() from public,anon,authenticated,service_role;
create trigger registration_service_commitment_approved
  after update of status,enterprise_id on public.enterprise_applications
  for each row execute function private.create_registration_service_commitment();
