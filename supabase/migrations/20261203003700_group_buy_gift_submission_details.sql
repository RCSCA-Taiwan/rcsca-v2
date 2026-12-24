alter table public.group_buy_v2_reward_contributions
  add column application_item_number smallint check(application_item_number between 1 and 2),
  add column delivery_terms text check(length(btrim(delivery_terms)) between 1 and 500),
  add constraint group_buy_contribution_item_number_v2 unique(proposal_id,application_item_number);

alter table private.group_buy_application_photos_v2
  drop constraint group_buy_application_photos_v2_display_order_check,
  add column contribution_id uuid unique references public.group_buy_v2_reward_contributions(id),
  add constraint group_buy_photo_purpose_v2 check (
    (contribution_id is null and display_order between 1 and 5)
    or (contribution_id is not null and display_order between 6 and 7)
  );

create or replace function public.submit_group_buy_application_v2(p_request uuid,p_enterprise uuid,p_application jsonb)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
 v_user uuid:=auth.uid();
 v_previous private.group_buy_application_requests_v2%rowtype;
 v_payload jsonb:=jsonb_build_object('enterprise',p_enterprise,'application',p_application);
 v_proposal uuid;
 v_group numeric(12,2);
 v_retail numeric(12,2);
 v_quantity integer;
 v_item text:=p_application->>'item_type';
 v_gifts jsonb:=p_application->'gifts';
 v_category text;
 v_buyer_limit integer;
 v_methods jsonb:=p_application->'shipping';
begin
 if v_user is null or p_request is null or jsonb_typeof(p_application) is distinct from 'object'
   or octet_length(p_application::text)>24000 then raise exception 'invalid_group_buy_application'; end if;
 perform 1 from public.profiles where id=v_user and is_active for no key update;
 if not found then raise exception 'group_buy_application_closed'; end if;
 perform 1 from private.group_buy_application_preview_v2 where user_id=v_user for share;
 if not found then raise exception 'group_buy_application_closed'; end if;

 select * into v_previous from private.group_buy_application_requests_v2
   where user_id=v_user and request_id=p_request;
 if found then
   if v_previous.payload<>v_payload then raise exception 'group_buy_application_request_mismatch'; end if;
   return v_previous.proposal_id;
 end if;

 if p_enterprise is null then
   if (private.member_points_wallet(v_user)->>'status') is distinct from 'active_cycle'
   then raise exception 'active_member_required'; end if;
   v_category:='individual_member';
 else
   perform 1 from public.enterprises e join public.enterprise_users u on u.enterprise_id=e.id
   where e.id=p_enterprise and e.status='approved' and u.user_id=v_user and u.role in ('admin','editor')
   for share of e,u;
   if not found then raise exception 'group_buy_enterprise_unavailable'; end if;
   v_category:='enterprise_shop';
 end if;

 if v_item is null or v_item not in ('product','bundle')
   or coalesce(length(btrim(p_application->>'title')),0) not between 1 and 180
   or coalesce(length(btrim(p_application->>'description')),0) not between 1 and 2000
   or coalesce(length(btrim(p_application->>'retail_evidence')),0) not between 1 and 800
   or coalesce(length(btrim(p_application->>'fulfillment_terms')),0) not between 1 and 1000
   or coalesce(length(btrim(p_application->>'return_terms')),0) not between 1 and 1000
   or (p_application->>'quantity_limit') is null or (p_application->>'quantity_limit') not in ('50','100')
   or coalesce(p_application->>'retail_price','') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
   or coalesce(p_application->>'group_price','') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
 then raise exception 'invalid_group_buy_application'; end if;
 v_retail:=(p_application->>'retail_price')::numeric;
 v_group:=(p_application->>'group_price')::numeric;
 v_quantity:=(p_application->>'quantity_limit')::int;
 if coalesce(p_application->>'per_buyer_limit','') !~ '^[0-9]{1,3}$'
 then raise exception 'invalid_group_buy_buyer_limit'; end if;
 v_buyer_limit:=(p_application->>'per_buyer_limit')::int;
 if v_buyer_limit not between 1 and v_quantity then raise exception 'invalid_group_buy_buyer_limit'; end if;
 perform private.validate_group_buy_shipping_v2(v_methods,v_quantity);
 if v_group<=0 or v_group>=v_retail then raise exception 'group_price_must_be_lower'; end if;
 if jsonb_typeof(v_gifts) is distinct from 'array' then raise exception 'invalid_group_buy_gifts'; end if;
 if jsonb_array_length(v_gifts)<>(case when p_enterprise is null then 2 else 0 end)
   or exists(select 1 from jsonb_array_elements(v_gifts) as gifts(g)
     where jsonb_typeof(g) is distinct from 'object'
        or coalesce(length(btrim(g->>'title')),0) not between 1 and 180
        or coalesce(length(btrim(g->>'description')),0) not between 1 and 1000
        or coalesce(length(btrim(g->>'delivery_terms')),0) not between 1 and 500
        or coalesce(g->>'reference_value','') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
        or coalesce(g->>'photo_path','') !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$')
 then raise exception 'invalid_group_buy_gifts'; end if;

 insert into public.group_buy_proposals_v2(proposer_user_id,enterprise_id,title,description,item_type,
   retail_price,group_price,quantity_limit,retail_evidence,fulfillment_terms,return_terms,status,
   proposer_category,required_reward_item_quantity,per_buyer_limit,shipping_config)
 values(v_user,p_enterprise,btrim(p_application->>'title'),btrim(p_application->>'description'),v_item,
   v_retail,v_group,v_quantity,btrim(p_application->>'retail_evidence'),btrim(p_application->>'fulfillment_terms'),
   btrim(p_application->>'return_terms'),'submitted',v_category,jsonb_array_length(v_gifts),v_buyer_limit,jsonb_build_object('methods',v_methods)) returning id into v_proposal;

 insert into public.group_buy_v2_reward_contributions(proposal_id,item_title,item_description,quantity,
   reference_value_twd,delivery_terms,application_item_number)
   select v_proposal,btrim(g->>'title'),btrim(g->>'description'),1,
     (g->>'reference_value')::numeric,btrim(g->>'delivery_terms'),ord::smallint
   from jsonb_array_elements(v_gifts) with ordinality as gifts(g,ord);
 insert into private.group_buy_application_requests_v2 values(v_user,p_request,v_proposal,v_payload);
 return v_proposal;
end;
$$;

create or replace function public.submit_group_buy_application_with_photos_v2(
 p_request uuid,p_enterprise uuid,p_application jsonb,p_photos text[]
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_paths text[]:=coalesce(p_photos,array[]::text[]);
 v_proposal uuid;
 v_existing text[];
 v_gift record;
begin
 if v_actor is null or cardinality(v_paths)>5 or coalesce(array_ndims(v_paths),1)<>1
   or cardinality(v_paths)<>(select count(distinct path) from unnest(v_paths) path)
   or exists(select 1 from unnest(v_paths) path where path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
     or split_part(path,'/',1)<>v_actor::text)
 then raise exception 'invalid_group_buy_photos'; end if;

 -- The submission function serializes by applicant and includes the paths in its idempotency payload.
 v_proposal:=public.submit_group_buy_application_v2(p_request,p_enterprise,
   case when cardinality(v_paths)=0 then p_application
        else p_application||jsonb_build_object('photo_paths',to_jsonb(v_paths)) end);
 select array(select storage_path from private.group_buy_application_photos_v2
   where proposal_id=v_proposal and contribution_id is null order by display_order) into v_existing;
 if v_existing<>v_paths then
 if cardinality(v_existing)>0 or exists (
   select 1 from unnest(v_paths) path
   where not exists(select 1 from storage.objects o where o.bucket_id='group-buy-application-photos' and o.name=path)
      or exists(select 1 from private.group_buy_application_photos_v2 x where x.storage_path=path)
 ) then raise exception 'invalid_group_buy_photos'; end if;

 insert into private.group_buy_application_photos_v2(proposal_id,storage_path,display_order)
 select v_proposal,path,ordinal::smallint from unnest(v_paths) with ordinality as paths(path,ordinal);
 end if;

 -- New gift rows have a stable item number. Existing rows without one remain readable.
 for v_gift in
   select g.id,g.application_item_number,
     (p_application->'gifts'->(g.application_item_number-1))->>'photo_path' as storage_path
   from public.group_buy_v2_reward_contributions g
   where g.proposal_id=v_proposal and g.application_item_number is not null
   order by g.application_item_number
 loop
   if exists(select 1 from private.group_buy_application_photos_v2 x
     where x.contribution_id=v_gift.id and x.storage_path=v_gift.storage_path) then continue; end if;
   if v_gift.storage_path is null or split_part(v_gift.storage_path,'/',1)<>v_actor::text
     or not exists(select 1 from storage.objects o where o.bucket_id='group-buy-application-photos' and o.name=v_gift.storage_path)
     or exists(select 1 from private.group_buy_application_photos_v2 x where x.storage_path=v_gift.storage_path)
   then raise exception 'invalid_group_buy_gift_photos'; end if;
   insert into private.group_buy_application_photos_v2(proposal_id,contribution_id,display_order,storage_path)
     values(v_proposal,v_gift.id,5+v_gift.application_item_number,v_gift.storage_path);
 end loop;
 return v_proposal;
end;
$$;

create or replace function public.group_buy_application_photo_paths_v2(p_proposal uuid)
returns text[] language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not exists (
   select 1 from public.group_buy_proposals_v2 p where p.id=p_proposal
     and (p.proposer_user_id=auth.uid() or private.is_admin('admin'))
 ) then raise exception 'group_buy_application_unavailable'; end if;
 return array(select storage_path from private.group_buy_application_photos_v2
   where proposal_id=p_proposal and contribution_id is null order by display_order);
end;
$$;

create function public.group_buy_gift_submission_details_v2(p_proposal uuid)
returns table(contribution_id uuid,title text,item_number smallint,reference_value_twd numeric,delivery_terms text,photo_path text)
language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not exists(
   select 1 from public.group_buy_proposals_v2 p where p.id=p_proposal
     and (p.proposer_user_id=auth.uid() or private.is_admin('admin'))
 ) then raise exception 'group_buy_application_unavailable'; end if;
 return query
 select g.id,g.item_title,g.application_item_number,g.reference_value_twd,g.delivery_terms,p.storage_path
 from public.group_buy_v2_reward_contributions g
 left join private.group_buy_application_photos_v2 p on p.contribution_id=g.id
 where g.proposal_id=p_proposal
 order by g.application_item_number nulls last,g.id;
end;
$$;
revoke all on function public.group_buy_gift_submission_details_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.group_buy_gift_submission_details_v2(uuid) to authenticated;
