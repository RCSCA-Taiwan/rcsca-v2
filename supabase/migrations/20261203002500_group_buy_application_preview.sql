alter table public.group_buy_proposals_v2 add column retail_evidence text;
create table private.group_buy_application_preview_v2 (
 user_id uuid primary key references public.profiles(id) on delete cascade
);
create table private.group_buy_application_requests_v2 (
 user_id uuid not null references public.profiles(id),
 request_id uuid not null,
 proposal_id uuid not null unique references public.group_buy_proposals_v2(id),
 payload jsonb not null,
 primary key(user_id,request_id)
);
alter table private.group_buy_application_preview_v2 enable row level security;
alter table private.group_buy_application_requests_v2 enable row level security;
revoke all on private.group_buy_application_preview_v2,private.group_buy_application_requests_v2
 from public,anon,authenticated,service_role;

create function public.group_buy_application_options_v2()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare v_user uuid:=auth.uid();
begin
 if not exists(select 1 from private.group_buy_application_preview_v2 where user_id=v_user)
   or not exists(select 1 from public.profiles where id=v_user and is_active)
 then return jsonb_build_object('enabled',false,'individual',false,'enterprises','[]'::jsonb); end if;
 return jsonb_build_object('enabled',true,
   'individual',(private.member_points_wallet(v_user)->>'status') is not distinct from 'active_cycle',
   'enterprises',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'name',coalesce(e.display_name,e.legal_name)) order by e.legal_name,e.id)
     from public.enterprises e where e.status='approved' and exists (
       select 1 from public.enterprise_users u where u.enterprise_id=e.id and u.user_id=v_user
       and u.role in ('admin','editor')
     )),'[]'::jsonb));
end;
$$;

create function public.submit_group_buy_application_v2(p_request uuid,p_enterprise uuid,p_application jsonb)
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
 if v_group<=0 or v_group>=v_retail then raise exception 'group_price_must_be_lower'; end if;
 if jsonb_typeof(v_gifts) is distinct from 'array' then raise exception 'invalid_group_buy_gifts'; end if;
 if jsonb_array_length(v_gifts)<>(case when p_enterprise is null then 2 else 0 end)
   or exists(select 1 from jsonb_array_elements(v_gifts) as gifts(g)
     where jsonb_typeof(g) is distinct from 'object'
        or coalesce(length(btrim(g->>'title')),0) not between 1 and 180
        or coalesce(length(btrim(g->>'description')),0) not between 1 and 1000)
 then raise exception 'invalid_group_buy_gifts'; end if;

 insert into public.group_buy_proposals_v2(proposer_user_id,enterprise_id,title,description,item_type,
   retail_price,group_price,quantity_limit,retail_evidence,fulfillment_terms,return_terms,status,
   proposer_category,required_reward_item_quantity)
 values(v_user,p_enterprise,btrim(p_application->>'title'),btrim(p_application->>'description'),v_item,
   v_retail,v_group,v_quantity,btrim(p_application->>'retail_evidence'),btrim(p_application->>'fulfillment_terms'),
   btrim(p_application->>'return_terms'),'submitted',v_category,jsonb_array_length(v_gifts)) returning id into v_proposal;
 insert into public.group_buy_v2_reward_contributions(proposal_id,item_title,item_description,quantity)
   select v_proposal,btrim(g->>'title'),btrim(g->>'description'),1 from jsonb_array_elements(v_gifts) as gifts(g);
 insert into private.group_buy_application_requests_v2 values(v_user,p_request,v_proposal,v_payload);
 return v_proposal;
end;
$$;

create function public.my_group_buy_applications_v2()
returns table(id uuid,title text,status text,created_at timestamptz)
language sql stable security definer set search_path=''
as $$
 select p.id,p.title,p.status,p.created_at from public.group_buy_proposals_v2 p
 where p.proposer_user_id=auth.uid()
 order by p.created_at desc,p.id limit 50
$$;
revoke all on function public.group_buy_application_options_v2(),public.submit_group_buy_application_v2(uuid,uuid,jsonb),
 public.my_group_buy_applications_v2() from public,anon,authenticated,service_role;
grant execute on function public.group_buy_application_options_v2(),public.submit_group_buy_application_v2(uuid,uuid,jsonb),
 public.my_group_buy_applications_v2() to authenticated;
