create table private.enterprise_product_delivery_events_v2 (
  id bigint generated always as identity primary key,
  order_id uuid not null references private.enterprise_product_orders_v2(id),
  operation_id uuid not null,
  actor_id uuid not null references auth.users(id),
  state text not null check (state in ('delivery_exception','delivery_resumed','return_received')),
  note text not null check (length(btrim(note)) between 1 and 500),
  created_at timestamptz not null default clock_timestamp(),
  unique (order_id, operation_id)
);
create index enterprise_product_delivery_events_order_idx_v2
  on private.enterprise_product_delivery_events_v2(order_id, id desc);
alter table private.enterprise_product_delivery_events_v2 enable row level security;
revoke all on private.enterprise_product_delivery_events_v2 from public,anon,authenticated,service_role;

create function public.admin_record_product_delivery_event_v2(
  p_order uuid,p_operation uuid,p_state text,p_note text,p_expected_event text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_dispatched_at timestamptz;
  v_previous private.enterprise_product_delivery_events_v2%rowtype;
  v_state text;
  v_event_id text;
  v_note text := btrim(p_note);
begin
  if v_actor is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;
  if p_operation is null or p_state is null
    or p_state not in ('delivery_exception','delivery_resumed','return_received')
    or coalesce(length(v_note),0) not between 1 and 500 then
    raise exception 'invalid_product_delivery_event';
  end if;

  select dispatched_at into v_dispatched_at
  from private.enterprise_product_orders_v2 where id=p_order for update;
  if v_dispatched_at is null then raise exception 'product_order_not_dispatched'; end if;

  select * into v_previous from private.enterprise_product_delivery_events_v2
  where order_id=p_order and operation_id=p_operation;
  if found then
    if v_previous.actor_id<>v_actor or v_previous.state<>p_state or v_previous.note<>v_note then
      raise exception 'product_delivery_event_mismatch';
    end if;
    return;
  end if;

  select state,id::text into v_state,v_event_id from private.enterprise_product_delivery_events_v2
  where order_id=p_order order by id desc limit 1;
  if v_event_id is distinct from p_expected_event then raise exception 'product_delivery_event_changed'; end if;
  if (p_state='delivery_exception' and coalesce(v_state,'delivery_resumed')<>'delivery_resumed')
    or (p_state<>'delivery_exception' and v_state is distinct from 'delivery_exception') then
    raise exception 'invalid_product_delivery_transition';
  end if;

  insert into private.enterprise_product_delivery_events_v2(order_id,operation_id,actor_id,state,note)
  values(p_order,p_operation,v_actor,p_state,v_note);
end;
$$;
revoke all on function public.admin_record_product_delivery_event_v2(uuid,uuid,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_record_product_delivery_event_v2(uuid,uuid,text,text,text) to authenticated;

create function private.enterprise_product_delivery_state_v2(p_order uuid)
returns text language sql stable security invoker set search_path=''
as $$
  select case when state='delivery_resumed' then 'dispatched' else state end
  from private.enterprise_product_delivery_events_v2 where order_id=p_order order by id desc limit 1
$$;
revoke all on function private.enterprise_product_delivery_state_v2(uuid)
  from public,anon,authenticated,service_role;

create function public.admin_product_delivery_events_v2(p_order uuid)
returns table (id text,state text,note text,created_at timestamptz)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;

  return query select e.id::text,e.state,e.note,e.created_at
  from private.enterprise_product_delivery_events_v2 e
  where e.order_id=p_order
  order by e.id desc limit 100;
end;
$$;
revoke all on function public.admin_product_delivery_events_v2(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_product_delivery_events_v2(uuid) to authenticated;

create or replace function public.admin_enterprise_product_orders_v2()
returns table (
  reservation_id uuid,title text,quantity bigint,points bigint,status text,tracking_reference text
)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  return query
  select o.id, string_agg(c.title,'、' order by c.title,c.id),sum(r.quantity),sum(p.points),
    case when o.cancelled_at is not null then 'cancelled'
         when o.dispatched_at is not null then coalesce(private.enterprise_product_delivery_state_v2(o.id),'dispatched')
         else 'reserved' end,
    o.tracking_reference
  from private.enterprise_product_orders_v2 o
  join private.enterprise_product_order_lines_v2 l on l.order_id=o.id
  join private.enterprise_product_points_v2 p on p.reservation_id=l.reservation_id
  join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id
  join public.reward_catalog c on c.id=r.reward_id
  group by o.id
  order by (o.cancelled_at is null and o.dispatched_at is null) desc,o.created_at desc,o.id
  limit 100;
end;
$$;

create or replace function public.member_enterprise_product_orders_v2()
returns table (
  order_id uuid, title text, quantity bigint, points bigint, fee_ntd integer,
  status text, tracking_reference text, created_at timestamptz
)
language plpgsql stable security definer set search_path=''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'login_required'; end if;

  return query
  select o.id, string_agg(c.title,'、' order by c.title,c.id),
    sum(r.quantity),sum(p.points),d.fee_ntd,
    case when o.cancelled_at is not null then 'cancelled'
         when o.dispatched_at is not null then coalesce(private.enterprise_product_delivery_state_v2(o.id),'dispatched')
         else 'reserved' end,
    o.tracking_reference,o.created_at
  from private.enterprise_product_orders_v2 o
  join private.enterprise_product_delivery_v2 d on d.order_id=o.id
  join private.enterprise_product_order_lines_v2 l on l.order_id=o.id
  join private.enterprise_product_points_v2 p on p.reservation_id=l.reservation_id
  join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id and r.user_id=o.user_id
  join public.reward_catalog c on c.id=r.reward_id
  where o.user_id=v_user
  group by o.id,d.fee_ntd
  order by o.created_at desc,o.id
  limit 50;
end;
$$;
