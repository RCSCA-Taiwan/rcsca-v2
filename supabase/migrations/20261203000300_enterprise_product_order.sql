create table private.enterprise_product_orders_v2 (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  request_id uuid not null,
  items jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (user_id,request_id)
);
create table private.enterprise_product_order_lines_v2 (
  order_id uuid not null references private.enterprise_product_orders_v2(id),
  reservation_id uuid primary key references private.enterprise_product_points_v2(reservation_id)
);
create index enterprise_product_order_lines_order_v2
  on private.enterprise_product_order_lines_v2(order_id);
alter table private.enterprise_product_orders_v2 enable row level security;
alter table private.enterprise_product_order_lines_v2 enable row level security;
revoke all on private.enterprise_product_orders_v2, private.enterprise_product_order_lines_v2
  from public,anon,authenticated,service_role;

create function private.reserve_enterprise_product_order_v2(p_user uuid,p_request uuid,p_items jsonb)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
  v_items jsonb;
  v_order private.enterprise_product_orders_v2%rowtype;
  v_line record;
  v_reservation uuid;
  v_point_cost integer;
begin
  if p_user is null or p_request is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'invalid_product_order';
  end if;
  if jsonb_array_length(p_items) not between 1 and 50 then
    raise exception 'invalid_product_order';
  end if;
  select jsonb_agg(to_jsonb(i) order by i.reward_id) into v_items
  from jsonb_to_recordset(p_items) i(reward_id uuid,quantity integer,point_cost integer)
  having count(distinct i.reward_id)=count(*)
    and bool_and(i.quantity is not null and i.quantity>0 and i.point_cost is not null and i.point_cost>0);
  if v_items is null then raise exception 'invalid_product_order'; end if;

  -- The member lock serializes retries and wallet updates. Item order serializes shared stock.
  perform 1 from public.profiles where id=p_user and is_active for no key update;
  if not found then raise exception 'active_member_required'; end if;
  select * into v_order from private.enterprise_product_orders_v2
    where user_id=p_user and request_id=p_request;
  if found then
    if v_order.items<>v_items then raise exception 'product_order_request_mismatch'; end if;
    return v_order.id;
  end if;

  insert into private.enterprise_product_orders_v2(user_id,request_id,items)
    values(p_user,p_request,v_items) returning * into v_order;
  for v_line in
    select * from jsonb_to_recordset(v_items) i(reward_id uuid,quantity integer,point_cost integer)
    order by i.reward_id
  loop
    select c.point_cost into v_point_cost from public.reward_catalog c where c.id=v_line.reward_id for update;
    if not found or not exists (
      select 1 from private.enterprise_product_catalog_items_v2() i
      where i.reward_id=v_line.reward_id and i.available_quantity>=v_line.quantity
    ) then raise exception 'product_order_stock_unavailable'; end if;
    if v_point_cost is distinct from v_line.point_cost then raise exception 'product_order_price_changed'; end if;

    v_reservation:=private.reserve_enterprise_product_with_points_v2(
      p_user,gen_random_uuid(),v_line.reward_id,v_line.quantity);
    insert into private.enterprise_product_order_lines_v2(order_id,reservation_id)
      values(v_order.id,v_reservation);
  end loop;
  return v_order.id;
end;
$$;
revoke all on function private.reserve_enterprise_product_order_v2(uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;

-- Grouped orders will require a single dispatch or cancellation for the entire order.
create or replace function public.admin_product_redemptions_v2()
returns table (
  reservation_id uuid, title text, quantity integer, points integer,
  status text, tracking_reference text
)
language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;

  return query
  select r.id, c.title, r.quantity, p.points,
    case when p.cancelled_at is not null then 'cancelled'
         when d.reservation_id is not null then 'dispatched'
         else 'reserved' end,
    d.tracking_reference
  from private.enterprise_product_points_v2 p
  join public.enterprise_stock_reservations_v2 r on r.id=p.reservation_id
  join public.reward_catalog c on c.id=r.reward_id
  left join private.enterprise_product_dispatch_v2 d on d.reservation_id=r.id
  where not exists (
    select 1 from private.enterprise_product_order_lines_v2 l where l.reservation_id=r.id
  )
  order by (p.cancelled_at is null and d.reservation_id is null) desc, r.created_at desc, r.id
  limit 100;
end;
$$;

create or replace function public.admin_update_product_redemption_v2(
  p_reservation uuid, p_action text, p_tracking text default null
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_user uuid;
  v_cancelled_at timestamptz;
begin
  if v_actor is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;

  if exists (
    select 1 from private.enterprise_product_order_lines_v2 l where l.reservation_id=p_reservation
  ) then raise exception 'product_order_requires_group_action'; end if;

  if p_action='dispatch' then
    perform private.dispatch_enterprise_product_v2(p_reservation,p_tracking);
    return;
  end if;
  if p_action is distinct from 'cancel' or p_tracking is not null then
    raise exception 'invalid_product_redemption_action';
  end if;

  select user_id into v_user
  from public.enterprise_stock_reservations_v2 where id=p_reservation;
  if not found then raise exception 'product_redemption_unavailable'; end if;

  -- Check retry state after acquiring the same lock as dispatch and refund.
  perform 1 from public.profiles where id=v_user for no key update;
  select cancelled_at into v_cancelled_at
  from private.enterprise_product_points_v2 where reservation_id=p_reservation;
  if not found then raise exception 'product_redemption_unavailable'; end if;

  perform private.cancel_enterprise_product_with_points_v2(v_user,p_reservation);
  if v_cancelled_at is null then
    insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
    values(v_actor,'admin','physical_stock_cancelled_v2','enterprise_stock_reservation',p_reservation::text);
  end if;
end;
$$;

