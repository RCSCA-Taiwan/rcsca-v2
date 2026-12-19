alter table private.group_buy_reward_inventory_v2
 add column preview_available boolean not null default false;
create table private.group_buy_reward_allocations_v2 (
 reservation_id uuid primary key references public.enterprise_stock_reservations_v2(id),
 contribution_id uuid not null references private.group_buy_reward_inventory_v2(contribution_id),
 released_at timestamptz
);
create unique index group_buy_reward_active_allocation_v2
 on private.group_buy_reward_allocations_v2(contribution_id) where released_at is null;
alter table private.group_buy_reward_allocations_v2 enable row level security;
revoke all on private.group_buy_reward_allocations_v2 from public,anon,authenticated,service_role;

create function public.admin_set_group_buy_reward_preview_v2(p_contribution uuid,p_enabled boolean)
returns void language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=auth.uid(); v_reward uuid;
begin
 if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
 if p_enabled is null then raise exception 'invalid_group_buy_reward_inventory'; end if;
 select reward_id into v_reward from private.group_buy_reward_inventory_v2 where contribution_id=p_contribution;
 if not found then raise exception 'group_buy_reward_not_verified'; end if;
 perform 1 from public.reward_catalog where id=v_reward for update;
 update private.group_buy_reward_inventory_v2 set preview_available=p_enabled
 where contribution_id=p_contribution and preview_available is distinct from p_enabled;
 if found then
   insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
   values(v_actor,'admin',case when p_enabled then 'group_buy_reward_preview_enabled' else 'group_buy_reward_preview_disabled' end,
     'group_buy_reward_contribution',p_contribution::text);
 end if;
end;
$$;

create function public.admin_group_buy_reward_preview_states_v2(p_proposal uuid)
returns table(contribution_id uuid,preview_available boolean)
language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
 return query select i.contribution_id,i.preview_available
 from private.group_buy_reward_inventory_v2 i
 join public.group_buy_v2_reward_contributions g on g.id=i.contribution_id
 where g.proposal_id=p_proposal;
end;
$$;
revoke all on function public.admin_set_group_buy_reward_preview_v2(uuid,boolean),
 public.admin_group_buy_reward_preview_states_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_set_group_buy_reward_preview_v2(uuid,boolean),
 public.admin_group_buy_reward_preview_states_v2(uuid) to authenticated;

create view private.group_buy_reward_available_v2 with (security_invoker=true) as
select i.contribution_id,i.reward_id
from private.group_buy_reward_inventory_v2 i
join public.group_buy_v2_reward_contributions g on g.id=i.contribution_id
join public.group_buy_proposals_v2 p on p.id=g.proposal_id
join public.reward_catalog c on c.id=i.reward_id
where i.preview_available and g.review_status='verified' and g.verified_quantity=1 and g.received_quantity=1
 and p.proposer_category='individual_member' and p.enterprise_id is null and p.status in ('approved','scheduled')
 and c.status='draft' and c.fulfillment_type='delivery' and c.point_cost>0
 and (i.expires_on is null or i.expires_on>=(now() at time zone 'Asia/Taipei')::date)
 and (c.starts_at is null or c.starts_at<=now()) and (c.ends_at is null or c.ends_at>now())
 and not exists(select 1 from private.group_buy_reward_allocations_v2 a
   where a.contribution_id=i.contribution_id and a.released_at is null);
revoke all on private.group_buy_reward_available_v2 from public,anon,authenticated,service_role;

create or replace function private.enterprise_product_catalog_items_v2()
returns table (reward_id uuid, title text, point_cost integer, available_quantity bigint)
language sql stable security invoker set search_path=''
as $$
  select c.id, c.title, c.point_cost, sum(s.available_quantity)
  from private.enterprise_product_catalog_v2 d
  join public.reward_catalog c on c.id=d.reward_id
  join public.enterprise_reward_stock_catalog_v2 l on l.reward_id=c.id
  join public.enterprise_reward_stock_v2 s on s.receipt_id=l.receipt_id
  join public.enterprise_share_receipts r on r.id=s.receipt_id and r.plan_id=d.plan_id
  join public.enterprise_share_plans p on p.id=r.plan_id
  where c.status='draft' and c.fulfillment_type='delivery'
    and c.point_cost=s.points_per_unit and c.point_cost>0
    and p.resource_type='product' and p.status in ('accepted','completed')
    and r.kind='physical_stock' and r.verified_at is not null and r.verified_by is not null
    and s.available_quantity>0
    and (r.physical_expires_on is null or r.physical_expires_on>=(now() at time zone 'Asia/Taipei')::date)
    and (p.valid_from is null or p.valid_from<=(now() at time zone 'Asia/Taipei')::date)
    and (p.valid_until is null or p.valid_until>=(now() at time zone 'Asia/Taipei')::date)
    and (c.starts_at is null or c.starts_at<=now())
    and (c.ends_at is null or c.ends_at>now())
  group by c.id,c.title,c.point_cost
  union all
  select c.id,c.title,c.point_cost,1::bigint
  from private.group_buy_reward_available_v2 g join public.reward_catalog c on c.id=g.reward_id
$$;

create or replace function public.enterprise_stock_reserve_v2(p_user uuid,p_request uuid,p_reward uuid,p_quantity integer)
returns uuid language plpgsql security invoker set search_path='' as $$
declare v_id uuid; v_old public.enterprise_stock_reservations_v2%rowtype; v_left integer; v_take integer; b record; v_gift uuid;
begin
 if p_user is null or p_request is null or p_reward is null or p_quantity is null or p_quantity<=0 then raise exception 'Invalid reservation'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('enterprise-stock:'||p_user::text||':'||p_request::text,0));
 select * into v_old from public.enterprise_stock_reservations_v2 where user_id=p_user and request_id=p_request;
 if found then
 select * into strict v_old from public.enterprise_stock_reservations_v2 where id=v_old.id for update;
 if v_old.released_at is not null then raise exception 'Reservation already released'; end if;
 if v_old.reward_id<>p_reward or v_old.quantity<>p_quantity then raise exception 'Reservation request mismatch'; end if;
 return v_old.id;
 end if;
 perform 1 from public.reward_catalog c where c.id=p_reward
   and (c.status='approved' or (c.status='draft' and (exists(
     select 1 from private.enterprise_product_catalog_v2 d where d.reward_id=c.id
   ) or exists(select 1 from private.group_buy_reward_inventory_v2 i where i.reward_id=c.id)))) for update;
 if not found then raise exception 'Reward unavailable'; end if;
 insert into public.enterprise_stock_reservations_v2(user_id,request_id,reward_id,quantity) values(p_user,p_request,p_reward,p_quantity) returning id into v_id;
 if exists(select 1 from private.group_buy_reward_inventory_v2 i where i.reward_id=p_reward) then
   select contribution_id into v_gift from private.group_buy_reward_available_v2 where reward_id=p_reward;
   if not found or p_quantity<>1 then raise exception 'Insufficient verified stock'; end if;
   insert into private.group_buy_reward_allocations_v2(reservation_id,contribution_id) values(v_id,v_gift);
   return v_id;
 end if;
 v_left:=p_quantity;
 for b in select s.receipt_id,s.available_quantity
 from public.enterprise_reward_stock_catalog_v2 l
 join public.enterprise_reward_stock_v2 s on s.receipt_id=l.receipt_id
 join public.enterprise_share_receipts r on r.id=s.receipt_id
 join public.enterprise_share_plans p on p.id=r.plan_id
 join public.reward_catalog c on c.id=l.reward_id
 where l.reward_id=p_reward and c.point_cost=s.points_per_unit
 and (c.status='approved' or (c.status='draft' and exists(
   select 1 from private.enterprise_product_catalog_v2 d where d.reward_id=c.id
 )))
 and p.status in ('accepted','completed') and r.verified_at is not null and r.verified_by is not null
 and s.available_quantity>0
 and (r.physical_expires_on is null or r.physical_expires_on>=(now() at time zone 'Asia/Taipei')::date)
 and (p.valid_from is null or p.valid_from<=(now() at time zone 'Asia/Taipei')::date)
 and (p.valid_until is null or p.valid_until>=(now() at time zone 'Asia/Taipei')::date)
 and (c.starts_at is null or c.starts_at<=now()) and (c.ends_at is null or c.ends_at>now())
 order by least(r.physical_expires_on,p.valid_until) nulls last,s.receipt_id for update of s
 loop
 v_take:=least(v_left,b.available_quantity);
 update public.enterprise_reward_stock_v2 set available_quantity=available_quantity-v_take where receipt_id=b.receipt_id;
 insert into public.enterprise_stock_allocations_v2 values(v_id,b.receipt_id,v_take);
 v_left:=v_left-v_take;
 exit when v_left=0;
 end loop;
 if v_left<>0 then raise exception 'Insufficient verified stock'; end if;
 return v_id;
end $$;

create or replace function private.reserve_enterprise_product_with_points_v2(
  p_user uuid,p_request uuid,p_reward uuid,p_quantity integer
)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
  v_existing public.enterprise_stock_reservations_v2%rowtype;
  v_reward public.reward_catalog%rowtype;
  v_wallet jsonb;
  v_expires timestamptz;
  v_cost bigint;
  v_id uuid;
begin
  if p_user is null or p_request is null or p_reward is null or p_quantity is null or p_quantity<1
  then raise exception 'invalid_product_redemption'; end if;

  -- Wallet mutations share the profile lock used by existing redemption flows.
  perform 1 from public.profiles where id=p_user and is_active for no key update;
  if not found then raise exception 'active_member_required'; end if;

  select * into v_existing from public.enterprise_stock_reservations_v2
  where user_id=p_user and request_id=p_request;
  if found then
    if v_existing.reward_id<>p_reward or v_existing.quantity<>p_quantity
      or v_existing.released_at is not null or not exists (
        select 1 from private.enterprise_product_points_v2
        where reservation_id=v_existing.id and cancelled_at is null
      )
    then raise exception 'product_redemption_request_mismatch'; end if;
    return v_existing.id;
  end if;

  select * into v_reward from public.reward_catalog c where c.id=p_reward
    and c.fulfillment_type='delivery' and c.status in ('draft','approved')
    and (exists(select 1 from private.enterprise_product_catalog_v2 d where d.reward_id=c.id)
      or exists(select 1 from private.group_buy_reward_inventory_v2 i where i.reward_id=c.id))
  for update;
  if not found then raise exception 'product_redemption_unavailable'; end if;

  v_wallet:=private.member_points_wallet(p_user);
  if v_wallet->>'status' is distinct from 'active_cycle' then raise exception 'active_member_required'; end if;
  v_expires:=(v_wallet->>'expires_at')::timestamptz;
  v_cost:=v_reward.point_cost::bigint*p_quantity;
  if v_cost is null or v_cost<1 or v_cost>2147483647 or v_expires is null or v_expires<=now()
  then raise exception 'invalid_product_redemption'; end if;
  if coalesce((v_wallet->>'balance')::bigint,0)<v_cost then raise exception 'insufficient_points'; end if;

  v_id:=public.enterprise_stock_reserve_v2(p_user,p_request,p_reward,p_quantity);
  insert into private.enterprise_product_points_v2(reservation_id,points,points_expires_at)
  values(v_id,v_cost::integer,v_expires);
  insert into public.point_transactions(user_id,tx_type,points,source_type,source_id,description,created_by,expires_at)
  values(p_user,'spend',-v_cost::integer,'enterprise_product_spend_v2',v_id,'企業商品兌換扣除共享點',p_user,v_expires);
  return v_id;
end;
$$;

create or replace function public.enterprise_stock_release_v2(p_reservation uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare v_r public.enterprise_stock_reservations_v2%rowtype; v_reward uuid; b record;
begin
 select reward_id into v_reward from public.enterprise_stock_reservations_v2 where id=p_reservation;
 if not found then raise exception 'Unknown reservation'; end if;
 perform 1 from public.reward_catalog where id=v_reward for update;
 select * into strict v_r from public.enterprise_stock_reservations_v2 where id=p_reservation for update;
 if v_r.released_at is not null then return; end if;
 if exists(select 1 from private.group_buy_reward_allocations_v2 where reservation_id=p_reservation) then
   update private.group_buy_reward_allocations_v2 set released_at=clock_timestamp()
    where reservation_id=p_reservation and released_at is null;
   if not found or v_r.quantity<>1 then raise exception 'Allocation mismatch'; end if;
   update public.enterprise_stock_reservations_v2 set released_at=clock_timestamp() where id=p_reservation;
   return;
 end if;
 if (select coalesce(sum(quantity),0) from public.enterprise_stock_allocations_v2 where reservation_id=p_reservation)<>v_r.quantity then raise exception 'Allocation mismatch'; end if;
 for b in select receipt_id,quantity from public.enterprise_stock_allocations_v2 where reservation_id=p_reservation order by receipt_id loop
 update public.enterprise_reward_stock_v2 set available_quantity=available_quantity+b.quantity where receipt_id=b.receipt_id;
 if not found then raise exception 'Missing stock batch'; end if;
 end loop;
 update public.enterprise_stock_reservations_v2 set released_at=clock_timestamp() where id=p_reservation;
end $$;

create or replace function private.dispatch_enterprise_product_v2(p_reservation uuid,p_tracking text)
returns void language plpgsql security invoker set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_user uuid;
  v_tracking text := btrim(coalesce(p_tracking,''));
  v_previous text;
  v_today date := (statement_timestamp() at time zone 'Asia/Taipei')::date;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if length(v_tracking) not between 1 and 180 then raise exception 'invalid_product_tracking'; end if;

  select user_id into v_user from public.enterprise_stock_reservations_v2 where id=p_reservation;
  if not found then raise exception 'product_redemption_unavailable'; end if;
  -- Same serialization point as cancellation and wallet mutations.
  perform 1 from public.profiles where id=v_user for no key update;
  if not found then raise exception 'product_redemption_unavailable'; end if;

  select tracking_reference into v_previous from private.enterprise_product_dispatch_v2
    where reservation_id=p_reservation;
  if found then
    if v_previous<>v_tracking then raise exception 'product_dispatch_request_mismatch'; end if;
    return;
  end if;

  if not exists (
    select 1 from private.enterprise_product_points_v2 p
    join public.enterprise_stock_reservations_v2 r on r.id=p.reservation_id
    where r.id=p_reservation and r.released_at is null and p.cancelled_at is null
      and r.quantity=(select coalesce(sum(a.quantity),0) from public.enterprise_stock_allocations_v2 a where a.reservation_id=r.id)
      +(select count(*) from private.group_buy_reward_allocations_v2 g where g.reservation_id=r.id and g.released_at is null)
  ) then raise exception 'product_redemption_unavailable'; end if;
  if exists (
    select 1 from private.group_buy_reward_allocations_v2 a
    join private.group_buy_reward_inventory_v2 i on i.contribution_id=a.contribution_id
    where a.reservation_id=p_reservation and i.expires_on<v_today
  ) or exists (
    select 1 from public.enterprise_stock_allocations_v2 a
    join public.enterprise_share_receipts r on r.id=a.receipt_id
    where a.reservation_id=p_reservation and r.physical_expires_on<v_today
  ) then raise exception 'product_batch_expired'; end if;

  insert into private.enterprise_product_dispatch_v2(reservation_id,dispatched_by,tracking_reference)
  values(p_reservation,v_actor,v_tracking);
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'admin','physical_stock_dispatched_v2','enterprise_stock_reservation',p_reservation::text);
end;
$$;
