alter table public.group_buy_proposals_v2
  add column per_buyer_limit integer check(per_buyer_limit between 1 and quantity_limit);
alter table public.group_buy_v2_shipping_quotes
  add column units_per_box integer not null default 100 check(units_per_box between 1 and 100),
  add column free_from_units integer check(free_from_units between 1 and 100);

create function private.validate_group_buy_shipping_v2(p_methods jsonb,p_limit integer)
returns void language plpgsql immutable security invoker set search_path=''
as $$
declare v_method jsonb;
begin
  if jsonb_typeof(p_methods) is distinct from 'array'
    then raise exception 'invalid_group_buy_shipping'; end if;
  if jsonb_array_length(p_methods) not between 1 and 2 or
    (select count(distinct m->>'method') from jsonb_array_elements(p_methods) m)<>jsonb_array_length(p_methods)
  then raise exception 'invalid_group_buy_shipping'; end if;
  for v_method in select value from jsonb_array_elements(p_methods)
  loop
    if coalesce(v_method->>'method','') not in ('home','convenience_store')
      or coalesce(v_method->>'fee_per_box','') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$'
      or coalesce(v_method->>'units_per_box','') !~ '^[0-9]{1,3}$'
      or coalesce(v_method->>'free_from_units','') !~ '^([0-9]{1,3})?$'
    then raise exception 'invalid_group_buy_shipping'; end if;
    if (v_method->>'units_per_box')::int not between 1 and p_limit
      or (nullif(v_method->>'free_from_units','')::int not between 1 and p_limit)
    then raise exception 'invalid_group_buy_shipping'; end if;
  end loop;
end;
$$;
revoke all on function private.validate_group_buy_shipping_v2(jsonb,integer) from public,anon,authenticated,service_role;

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
        or coalesce(length(btrim(g->>'description')),0) not between 1 and 1000)
 then raise exception 'invalid_group_buy_gifts'; end if;

 insert into public.group_buy_proposals_v2(proposer_user_id,enterprise_id,title,description,item_type,
   retail_price,group_price,quantity_limit,retail_evidence,fulfillment_terms,return_terms,status,
   proposer_category,required_reward_item_quantity,per_buyer_limit,shipping_config)
 values(v_user,p_enterprise,btrim(p_application->>'title'),btrim(p_application->>'description'),v_item,
   v_retail,v_group,v_quantity,btrim(p_application->>'retail_evidence'),btrim(p_application->>'fulfillment_terms'),
   btrim(p_application->>'return_terms'),'submitted',v_category,jsonb_array_length(v_gifts),v_buyer_limit,jsonb_build_object('methods',v_methods)) returning id into v_proposal;
 insert into public.group_buy_v2_reward_contributions(proposal_id,item_title,item_description,quantity)
   select v_proposal,btrim(g->>'title'),btrim(g->>'description'),1 from jsonb_array_elements(v_gifts) as gifts(g);
 insert into private.group_buy_application_requests_v2 values(v_user,p_request,v_proposal,v_payload);
 return v_proposal;
end;
$$;

create or replace function public.admin_group_buy_application_queue_v2()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
 return coalesce((
   select jsonb_agg(to_jsonb(entry) order by (entry.status in ('submitted','approved')) desc,entry.created_at desc,entry.id) from (
     select p.id,p.title,coalesce(e.display_name,e.legal_name) as enterprise_name,owner.display_name as applicant_name,p.description,p.item_type,p.retail_price,p.group_price,p.quantity_limit,p.per_buyer_limit,p.shipping_config,
       p.retail_evidence,p.fulfillment_terms,p.return_terms,p.status,p.proposer_category,
       p.application_review_note,p.fee_base_snapshot,p.fee_per_order_snapshot,p.scheduled_week,p.weekly_slot,p.created_at,
       coalesce((select jsonb_agg(jsonb_build_object('id',g.id,'title',g.item_title,'description',g.item_description,
         'verified',g.review_status='verified') order by g.created_at,g.id)
         from public.group_buy_v2_reward_contributions g where g.proposal_id=p.id),'[]'::jsonb) as gifts
     from public.group_buy_proposals_v2 p
     join private.group_buy_application_requests_v2 a on a.proposal_id=p.id
     left join public.enterprises e on e.id=p.enterprise_id
     left join public.profiles owner on owner.id=p.proposer_user_id
     where p.status in ('submitted','approved','rejected','scheduled')
     order by (p.status in ('submitted','approved')) desc,p.created_at desc,p.id limit 100
   ) entry
 ),'[]'::jsonb);
end;
$$;

create or replace function public.admin_group_buy_application_action_v2(
 p_proposal uuid,p_action text,p_note text default null,p_gift uuid default null,p_week date default null
)
returns void language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_proposal public.group_buy_proposals_v2%rowtype;
 v_note text:=nullif(btrim(p_note),'');
 v_policy integer;
 v_slot smallint;
begin
 if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
 if p_action is null or p_action not in ('approve','reject','verify_gift','schedule')
    or length(v_note)>1000 or (p_action='reject' and v_note is null)
    or (p_action='verify_gift') is distinct from (p_gift is not null)
    or (p_action='schedule') is distinct from (p_week is not null)
 then raise exception 'invalid_group_buy_review'; end if;
 if p_action='schedule' then
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('group-buy-week:'||p_week::text,0));
 end if;
 select p.* into v_proposal from public.group_buy_proposals_v2 p
 join private.group_buy_application_requests_v2 a on a.proposal_id=p.id
 where p.id=p_proposal for update of p;
 if not found then raise exception 'group_buy_application_unavailable'; end if;

 case p_action
 when 'approve' then
   if v_proposal.status='approved' and v_proposal.application_review_note is not distinct from v_note then return; end if;
   if v_proposal.status<>'submitted' then raise exception 'group_buy_review_state_changed'; end if;
   perform private.assert_group_buy_applicant_v2(v_proposal);
   if v_proposal.proposer_category='enterprise_shop' then
     select id into v_policy from public.group_buy_v2_fee_policies
     where effective_from<=now() and base_fee=2000 and per_order_fee=20
     order by effective_from desc limit 1;
     if not found then raise exception 'group_buy_fee_policy_unavailable'; end if;
   end if;
   if v_proposal.shipping_config ? 'methods' then
     perform private.validate_group_buy_shipping_v2(v_proposal.shipping_config->'methods',v_proposal.quantity_limit);
     insert into public.group_buy_v2_shipping_quotes(proposal_id,method,fee,units_per_box,free_from_units)
       select p_proposal,m->>'method',(m->>'fee_per_box')::numeric,
         (m->>'units_per_box')::int,nullif(m->>'free_from_units','')::int
       from jsonb_array_elements(v_proposal.shipping_config->'methods') m;
   end if;
   update public.group_buy_proposals_v2 set status='approved',application_review_note=v_note,
     fee_policy_id=v_policy,fee_base_snapshot=case when v_policy is null then 1000 else 2000 end,
     fee_per_order_snapshot=case when v_policy is null then 0 else 20 end,updated_at=clock_timestamp()
     where id=p_proposal;
 when 'reject' then
   if v_proposal.status='rejected' and v_proposal.application_review_note is not distinct from v_note then return; end if;
   if v_proposal.status<>'submitted' then raise exception 'group_buy_review_state_changed'; end if;
   update public.group_buy_proposals_v2 set status='rejected',application_review_note=v_note,
     updated_at=clock_timestamp() where id=p_proposal;
 when 'verify_gift' then
   if v_proposal.status not in ('submitted','approved') or v_proposal.proposer_category is distinct from 'individual_member'
   then raise exception 'group_buy_review_state_changed'; end if;
   update public.group_buy_v2_reward_contributions set received_quantity=1,verified_quantity=1,
       review_status='verified',verified_by=v_actor,verified_at=clock_timestamp()
     where id=p_gift and proposal_id=p_proposal and quantity=1 and review_status in ('proposed','received');
   if not found then
     if exists(select 1 from public.group_buy_v2_reward_contributions
       where id=p_gift and proposal_id=p_proposal and review_status='verified') then return; end if;
     raise exception 'group_buy_gift_unavailable';
   end if;
 when 'schedule' then
   if v_proposal.status='scheduled' and v_proposal.scheduled_week=p_week then return; end if;
   if v_proposal.status<>'approved' then raise exception 'group_buy_review_state_changed'; end if;
   if p_week<(date_trunc('week',now() at time zone 'Asia/Taipei'))::date then raise exception 'invalid_group_buy_review'; end if;
   perform private.assert_group_buy_applicant_v2(v_proposal);
   v_slot:=public.group_buy_v2_schedule(p_proposal,p_week);
 end case;

 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id,note)
 values(v_actor,'admin','group_buy_application_'||p_action,'group_buy_proposal',p_proposal::text,
   case p_action when 'verify_gift' then p_gift::text when 'schedule' then p_week::text||' #'||v_slot::text else v_note end);
end;
$$;

create function public.group_buy_v2_shipping_quote(p_proposal uuid,p_method text,p_quantity integer)
returns numeric language plpgsql security invoker set search_path=''
as $$
declare v_shipping public.group_buy_v2_shipping_quotes%rowtype;
begin
 if p_quantity is null or p_quantity not between 1 and 100 then raise exception 'Invalid reservation'; end if;
 perform 1 from public.group_buy_proposals_v2 where id=p_proposal and status='open' for update;
 if not found then raise exception 'Campaign not open'; end if;
 select * into v_shipping from public.group_buy_v2_shipping_quotes where proposal_id=p_proposal and method=p_method;
 if not found then raise exception 'Shipping method unavailable'; end if;
 if p_quantity>=v_shipping.free_from_units then return 0; end if;
 return ceil(p_quantity::numeric/v_shipping.units_per_box)*v_shipping.fee;
end;
$$;
revoke all on function public.group_buy_v2_shipping_quote(uuid,text,integer) from public,anon,authenticated,service_role;

create or replace function public.group_buy_v2_reserve(
 p_proposal uuid,p_buyer uuid,p_request uuid,p_quantity integer,p_shipping numeric,p_expires timestamptz
) returns uuid language plpgsql security invoker set search_path='' as $$
declare
 v_proposal public.group_buy_proposals_v2%rowtype;
 v_existing public.group_buy_v2_orders%rowtype;
 v_used bigint;
 v_buyer_used bigint;
 v_id uuid;
begin
 if p_proposal is null or p_buyer is null or p_request is null or p_quantity is null
 or p_quantity not between 1 and 100 or p_shipping is null or p_shipping<0
 or p_shipping<>round(p_shipping,2) or p_expires is null then
 raise exception 'Invalid reservation';
 end if;
 -- Serialize retries across campaigns, then serialize stock for this campaign.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_buyer::text||':'||p_request::text,0));
 select * into v_existing from public.group_buy_v2_orders where buyer_id=p_buyer and request_id=p_request;
 if found then
 if v_existing.proposal_id<>p_proposal or v_existing.quantity<>p_quantity or v_existing.shipping_fee<>p_shipping then
 raise exception 'Idempotency conflict';
 end if;
 return v_existing.id;
 end if;
 select * into v_proposal from public.group_buy_proposals_v2 where id=p_proposal for update;
 if not found or v_proposal.status<>'open' then raise exception 'Campaign not open'; end if;
 if p_expires<=clock_timestamp() then raise exception 'Invalid expiry'; end if;
 if p_quantity>coalesce(v_proposal.per_order_limit,v_proposal.quantity_limit) then raise exception 'Order limit exceeded'; end if;
 update public.group_buy_v2_orders set status='expired'
 where proposal_id=p_proposal and status='reserved' and expires_at<=clock_timestamp();
 if v_proposal.per_buyer_limit is not null then
   select coalesce(sum(quantity),0) into v_buyer_used from public.group_buy_v2_orders
   where proposal_id=p_proposal and buyer_id=p_buyer and status in ('reserved','paid','shipped','delivered');
   if v_buyer_used+p_quantity>v_proposal.per_buyer_limit then raise exception 'Buyer limit exceeded'; end if;
 end if;
 select coalesce(sum(quantity),0) into v_used from public.group_buy_v2_orders
 where proposal_id=p_proposal and status in ('reserved','paid','shipped','delivered');
 if v_used+p_quantity>v_proposal.quantity_limit then raise exception 'Insufficient stock'; end if;
 insert into public.group_buy_v2_orders(proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at)
 values(p_proposal,p_buyer,p_request,p_quantity,v_proposal.group_price,p_shipping,p_expires) returning id into v_id;
 return v_id;
end $$;

create or replace function public.group_buy_v2_quoted_checkout(
 p_proposal uuid,p_request uuid,p_quantity integer,p_expires timestamptz,
 p_name text,p_phone text,p_method text,p_address text,p_chain text,p_store_code text,p_store_name text
) returns uuid language plpgsql security invoker set search_path='' as $$
declare
 v_actor uuid:=auth.uid();
 v_fee numeric;
 v_order public.group_buy_v2_orders%rowtype;
begin
 if v_actor is null or p_request is null or p_proposal is null then raise exception 'Authentication and request required'; end if;
 -- Match reservation lock ordering to avoid deadlocks on concurrent retries.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_actor::text||':'||p_request::text,0));
 select * into v_order from public.group_buy_v2_orders where buyer_id=v_actor and request_id=p_request;
 if found then
 if v_order.proposal_id<>p_proposal then raise exception 'Idempotency conflict'; end if;
 v_fee:=v_order.shipping_fee;
 else
 v_fee:=public.group_buy_v2_shipping_quote(p_proposal,p_method,p_quantity);
 end if;
 return public.group_buy_v2_checkout(p_proposal,v_actor,p_request,p_quantity,v_fee,p_expires,p_name,p_phone,p_method,p_address,p_chain,p_store_code,p_store_name);
end $$;
