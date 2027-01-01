alter table public.group_buy_v2_orders add column is_preview boolean not null default false,
 add constraint group_buy_preview_order_status_v2
 check (not is_preview or status in ('reserved','cancelled','expired'));

create table private.group_buy_checkout_preview_users_v2 (
 user_id uuid primary key references public.profiles(id) on delete cascade
);
create table private.group_buy_checkout_preview_slots_v2 (
 proposal_id uuid primary key references public.group_buy_proposals_v2(id)
);
create table private.group_buy_checkout_preview_operators_v2 (
 user_id uuid primary key references public.profiles(id) on delete cascade
);
alter table private.group_buy_checkout_preview_users_v2 enable row level security;
alter table private.group_buy_checkout_preview_slots_v2 enable row level security;
alter table private.group_buy_checkout_preview_operators_v2 enable row level security;
revoke all on private.group_buy_checkout_preview_users_v2,private.group_buy_checkout_preview_slots_v2,
 private.group_buy_checkout_preview_operators_v2 from public,anon,authenticated,service_role;

create function private.group_buy_checkout_preview_allowed_v2(p_proposal uuid,p_buyer uuid)
returns boolean language sql stable security invoker set search_path=''
as $$
  select exists(select 1 from private.group_buy_checkout_preview_slots_v2 where proposal_id=p_proposal)
    and exists(select 1 from private.group_buy_checkout_preview_users_v2 u
      join public.profiles p on p.id=u.user_id and p.is_active where u.user_id=p_buyer)
    and (private.member_points_wallet(p_buyer)->>'status') is not distinct from 'active_cycle'
$$;
revoke all on function private.group_buy_checkout_preview_allowed_v2(uuid,uuid) from public,anon,authenticated,service_role;

create function public.admin_set_group_buy_checkout_preview_v2(p_proposal uuid,p_enabled boolean)
returns void language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=auth.uid();
begin
 if v_actor is null or not private.is_admin('admin')
   or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=v_actor)
 then raise exception 'admin_required'; end if;
 if p_enabled is null then raise exception 'invalid_group_buy_preview'; end if;
 perform 1 from public.group_buy_proposals_v2 where id=p_proposal
   and (not p_enabled or status='scheduled') for update;
 if not found then raise exception 'group_buy_preview_unavailable'; end if;
 if p_enabled then
   if not exists(select 1 from public.group_buy_v2_shipping_quotes where proposal_id=p_proposal)
   then raise exception 'group_buy_preview_shipping_missing'; end if;
   insert into private.group_buy_checkout_preview_slots_v2 values(p_proposal) on conflict do nothing;
 else
   delete from private.group_buy_checkout_preview_slots_v2 where proposal_id=p_proposal;
 end if;
 if found then
   insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
   values(v_actor,'admin',case when p_enabled then 'group_buy_preview_enabled' else 'group_buy_preview_disabled' end,
     'group_buy_proposal',p_proposal::text);
 end if;
end;
$$;

create function public.admin_group_buy_checkout_previews_v2()
returns uuid[] language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_admin('admin')
   or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=auth.uid())
 then raise exception 'admin_required'; end if;
 return array(select proposal_id from private.group_buy_checkout_preview_slots_v2);
end;
$$;

create or replace function public.group_buy_v2_shipping_quote(p_proposal uuid,p_method text,p_quantity integer)
returns numeric language plpgsql security invoker set search_path=''
as $$
declare v_shipping public.group_buy_v2_shipping_quotes%rowtype;
begin
 if p_quantity is null or p_quantity not between 1 and 100 then raise exception 'Invalid reservation'; end if;
 perform 1 from public.group_buy_proposals_v2 where id=p_proposal and (status='open' or (status='scheduled' and
   private.group_buy_checkout_preview_allowed_v2(p_proposal,auth.uid()))) for update;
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
 v_preview boolean;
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
 if not found then raise exception 'Campaign not open'; end if;
 v_preview:=v_proposal.status='scheduled' and p_buyer=auth.uid()
   and private.group_buy_checkout_preview_allowed_v2(p_proposal,p_buyer);
 if v_proposal.status<>'open' and v_preview is not true then raise exception 'Campaign not open'; end if;
 if p_expires<=clock_timestamp() then raise exception 'Invalid expiry'; end if;
 if p_quantity>coalesce(v_proposal.per_order_limit,v_proposal.quantity_limit) then raise exception 'Order limit exceeded'; end if;
 update public.group_buy_v2_orders set status='expired'
 where proposal_id=p_proposal and is_preview=coalesce(v_preview,false) and status='reserved' and expires_at<=clock_timestamp();
 if v_proposal.per_buyer_limit is not null then
   select coalesce(sum(quantity),0) into v_buyer_used from public.group_buy_v2_orders
   where proposal_id=p_proposal and is_preview=coalesce(v_preview,false) and buyer_id=p_buyer and status in ('reserved','paid','shipped','delivered');
   if v_buyer_used+p_quantity>v_proposal.per_buyer_limit then raise exception 'Buyer limit exceeded'; end if;
 end if;
 select coalesce(sum(quantity),0) into v_used from public.group_buy_v2_orders
 where proposal_id=p_proposal and is_preview=coalesce(v_preview,false) and status in ('reserved','paid','shipped','delivered');
 if v_used+p_quantity>v_proposal.quantity_limit then raise exception 'Insufficient stock'; end if;
 insert into public.group_buy_v2_orders(proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,is_preview)
 values(p_proposal,p_buyer,p_request,p_quantity,v_proposal.group_price,p_shipping,p_expires,coalesce(v_preview,false)) returning id into v_id;
 return v_id;
end $$;

create function public.member_group_buy_checkout_previews_v2()
returns table (proposal_id uuid,title text,unit_price numeric,remaining bigint,methods text[])
language sql stable security definer set search_path=''
as $$
 select p.id,p.title,p.group_price,
   greatest(p.quantity_limit-coalesce((
    select sum(o.quantity) from public.group_buy_v2_orders o where o.proposal_id=p.id and o.is_preview
      and (o.status in ('paid','shipped','delivered') or (o.status='reserved' and o.expires_at>now()))
   ),0),0),
   array(select q.method from public.group_buy_v2_shipping_quotes q where q.proposal_id=p.id order by q.method)
 from private.group_buy_checkout_preview_slots_v2 s
 join public.group_buy_proposals_v2 p on p.id=s.proposal_id and p.status='scheduled'
 where private.group_buy_checkout_preview_allowed_v2(p.id,auth.uid())
 order by p.scheduled_week,p.weekly_slot,p.id limit 50
$$;

create function public.member_group_buy_preview_quote_v2(p_proposal uuid,p_method text,p_quantity integer)
returns numeric language plpgsql security definer set search_path=''
as $$
begin
 perform 1 from public.group_buy_proposals_v2 where id=p_proposal and status='scheduled' for update;
 if not found or not private.group_buy_checkout_preview_allowed_v2(p_proposal,auth.uid())
 then raise exception 'group_buy_preview_unavailable'; end if;
 return public.group_buy_v2_shipping_quote(p_proposal,p_method,p_quantity);
end;
$$;

create function public.member_group_buy_preview_checkout_v2(
 p_proposal uuid,p_request uuid,p_quantity integer,p_fee numeric,p_delivery jsonb
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_order public.group_buy_v2_orders%rowtype;
 v_method text:=p_delivery->>'method';
 v_fee numeric;
begin
 if v_actor is null or p_request is null or p_fee is null
   or jsonb_typeof(p_delivery) is distinct from 'object' or octet_length(p_delivery::text)>4000
 then raise exception 'invalid_group_buy_preview'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_actor::text||':'||p_request::text,0));
 perform 1 from public.group_buy_proposals_v2 where id=p_proposal and status='scheduled' for update;
 if not found or not private.group_buy_checkout_preview_allowed_v2(p_proposal,v_actor)
 then raise exception 'group_buy_preview_unavailable'; end if;

 select * into v_order from public.group_buy_v2_orders where buyer_id=v_actor and request_id=p_request;
 if found then
   if not v_order.is_preview or v_order.proposal_id<>p_proposal then raise exception 'Idempotency conflict'; end if;
   v_fee:=v_order.shipping_fee;
 else
   v_fee:=public.group_buy_v2_shipping_quote(p_proposal,v_method,p_quantity);
 end if;
 if v_fee<>p_fee then raise exception 'group_buy_shipping_fee_changed'; end if;

 return public.group_buy_v2_checkout(p_proposal,v_actor,p_request,p_quantity,v_fee,
   clock_timestamp()+interval '30 minutes',
   btrim(p_delivery->>'name'),btrim(p_delivery->>'phone'),v_method,
   nullif(btrim(p_delivery->>'address'),''),nullif(btrim(p_delivery->>'chain'),''),
   nullif(btrim(p_delivery->>'store_code'),''),nullif(btrim(p_delivery->>'store_name'),''));
end;
$$;

create function public.my_group_buy_checkout_previews_v2()
returns table (order_id uuid,title text,quantity integer,shipping_fee numeric,status text,expires_at timestamptz)
language sql stable security definer set search_path=''
as $$
 select o.id,p.title,o.quantity,o.shipping_fee,
   case when o.status='reserved' and o.expires_at<=now() then 'expired' else o.status end,o.expires_at
 from public.group_buy_v2_orders o join public.group_buy_proposals_v2 p on p.id=o.proposal_id
 where o.buyer_id=auth.uid() and o.is_preview
 order by o.created_at desc,o.id limit 50
$$;
revoke all on function public.admin_set_group_buy_checkout_preview_v2(uuid,boolean), public.admin_group_buy_checkout_previews_v2(),
 public.member_group_buy_checkout_previews_v2(),public.member_group_buy_preview_quote_v2(uuid,text,integer),
 public.member_group_buy_preview_checkout_v2(uuid,uuid,integer,numeric,jsonb),public.my_group_buy_checkout_previews_v2()
 from public,anon,authenticated,service_role;
grant execute on function public.admin_set_group_buy_checkout_preview_v2(uuid,boolean),public.admin_group_buy_checkout_previews_v2(),
 public.member_group_buy_checkout_previews_v2(),public.member_group_buy_preview_quote_v2(uuid,text,integer),
 public.member_group_buy_preview_checkout_v2(uuid,uuid,integer,numeric,jsonb),public.my_group_buy_checkout_previews_v2()
 to authenticated;
