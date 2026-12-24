alter table private.enterprise_product_orders_v2
  add column cancelled_at timestamptz,
  add column dispatched_at timestamptz,
  add column tracking_reference text,
  add constraint enterprise_product_order_fulfillment_v2 check (
    (cancelled_at is null or dispatched_at is null)
    and ((dispatched_at is null) = (tracking_reference is null))
  );

create function public.admin_update_enterprise_product_order_v2(
  p_order uuid,p_action text,p_tracking text default null
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_user uuid;
  v_order private.enterprise_product_orders_v2%rowtype;
  v_line uuid;
  v_has_lines boolean := false;
  v_tracking text := btrim(p_tracking);
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_action is null or p_action not in ('dispatch','cancel')
    or (p_action='cancel' and p_tracking is not null)
    or (p_action='dispatch' and coalesce(length(v_tracking),0) not between 1 and 180)
  then raise exception 'invalid_product_order_action'; end if;

  select user_id into v_user from private.enterprise_product_orders_v2 where id=p_order;
  if not found then raise exception 'product_order_unavailable'; end if;

  -- Match the lock order used by checkout and the underlying per-line wallet mutations.
  perform 1 from public.profiles where id=v_user for no key update;
  select * into strict v_order from private.enterprise_product_orders_v2 where id=p_order for update;
  if p_action='dispatch' then
    if v_order.cancelled_at is not null then raise exception 'product_order_cancelled'; end if;
    if v_order.dispatched_at is not null then
      if v_order.tracking_reference<>v_tracking then raise exception 'product_order_dispatch_mismatch'; end if;
      return;
    end if;
  else
    if v_order.dispatched_at is not null then raise exception 'product_order_already_dispatched'; end if;
    if v_order.cancelled_at is not null then return; end if;
  end if;

  for v_line in select reservation_id from private.enterprise_product_order_lines_v2
    where order_id=p_order order by reservation_id
  loop
    v_has_lines:=true;
    if p_action='dispatch' then
      perform private.dispatch_enterprise_product_v2(v_line,v_tracking);
    else
      perform private.cancel_enterprise_product_with_points_v2(v_user,v_line);
    end if;
  end loop;
  if not v_has_lines then raise exception 'product_order_unavailable'; end if;

  update private.enterprise_product_orders_v2
  set dispatched_at=case when p_action='dispatch' then clock_timestamp() end,
      cancelled_at=case when p_action='cancel' then clock_timestamp() end,
      tracking_reference=v_tracking
  where id=p_order;
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'admin',case when p_action='dispatch' then 'product_order_dispatched_v2'
    else 'product_order_cancelled_v2' end,'enterprise_product_order',p_order::text);
end;
$$;

revoke all on function public.admin_update_enterprise_product_order_v2(uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_update_enterprise_product_order_v2(uuid,text,text) to authenticated;

create function public.admin_enterprise_product_orders_v2()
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
         when o.dispatched_at is not null then 'dispatched' else 'reserved' end,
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
revoke all on function public.admin_enterprise_product_orders_v2() from public,anon,authenticated,service_role;
grant execute on function public.admin_enterprise_product_orders_v2() to authenticated;
