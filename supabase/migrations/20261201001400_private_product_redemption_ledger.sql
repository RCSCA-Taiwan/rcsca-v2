-- Permit internal reservations against mapped drafts without changing publication or RPC grants.
create or replace function public.enterprise_stock_reserve_v2(p_user uuid,p_request uuid,p_reward uuid,p_quantity integer)
returns uuid language plpgsql security invoker set search_path='' as $$
declare v_id uuid; v_old public.enterprise_stock_reservations_v2%rowtype; v_left integer; v_take integer; b record;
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
   and (c.status='approved' or (c.status='draft' and exists(
     select 1 from private.enterprise_product_catalog_v2 d where d.reward_id=c.id
   ))) for update;
 if not found then raise exception 'Reward unavailable'; end if;
 insert into public.enterprise_stock_reservations_v2(user_id,request_id,reward_id,quantity) values(p_user,p_request,p_reward,p_quantity) returning id into v_id;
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

create table private.enterprise_product_points_v2 (
  reservation_id uuid primary key references public.enterprise_stock_reservations_v2(id),
  points integer not null check(points>0),
  points_expires_at timestamptz not null,
  cancelled_at timestamptz
);
alter table private.enterprise_product_points_v2 enable row level security;
revoke all on private.enterprise_product_points_v2 from public,anon,authenticated,service_role;

create unique index enterprise_product_points_entry_once_v2
  on public.point_transactions(source_type,source_id)
  where source_type in ('enterprise_product_spend_v2','enterprise_product_refund_v2');

create function private.reserve_enterprise_product_with_points_v2(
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
    and exists(select 1 from private.enterprise_product_catalog_v2 d where d.reward_id=c.id)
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

create function private.cancel_enterprise_product_with_points_v2(p_user uuid,p_reservation uuid)
returns void language plpgsql security invoker set search_path=''
as $$
declare
  v_points private.enterprise_product_points_v2%rowtype;
begin
  perform 1 from public.profiles where id=p_user for no key update;
  if not found then raise exception 'product_redemption_unavailable'; end if;
  select p.* into v_points
  from private.enterprise_product_points_v2 p join public.enterprise_stock_reservations_v2 r on r.id=p.reservation_id
  where p.reservation_id=p_reservation and r.user_id=p_user for update of p;
  if not found then raise exception 'product_redemption_unavailable'; end if;
  if v_points.cancelled_at is not null then return; end if;

  if not exists (
    select 1 from public.point_transactions
    where source_type='enterprise_product_spend_v2' and source_id=p_reservation and user_id=p_user
      and tx_type='spend' and points=-v_points.points and expires_at=v_points.points_expires_at
  ) then raise exception 'product_spend_mismatch'; end if;

  perform public.enterprise_stock_release_v2(p_reservation);
  insert into public.point_transactions(user_id,tx_type,points,source_type,source_id,description,created_by,expires_at)
  values(p_user,'adjust',v_points.points,'enterprise_product_refund_v2',p_reservation,'取消企業商品兌換，退回原效期共享點',p_user,v_points.points_expires_at);
  update private.enterprise_product_points_v2 set cancelled_at=clock_timestamp() where reservation_id=p_reservation;
end;
$$;

-- Internal only. Do not expose until fulfillment and cancellation permissions are wired.
revoke all on function private.reserve_enterprise_product_with_points_v2(uuid,uuid,uuid,integer),
  private.cancel_enterprise_product_with_points_v2(uuid,uuid) from public,anon,authenticated,service_role;
