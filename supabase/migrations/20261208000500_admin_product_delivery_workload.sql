create function public.admin_enterprise_product_delivery_workload_v2()
returns table (pending_dispatch bigint,delivery_exceptions bigint,unacknowledged bigint,pending_returns bigint)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  return query
    select count(*) filter (where o.dispatched_at is null),
      count(*) filter (where o.dispatched_at is not null and e.state='delivery_exception'),
      count(*) filter (where o.dispatched_at is not null and e.state='delivery_exception' and e.acknowledged_at is null),
      count(*) filter (where o.dispatched_at is not null and e.state='return_received')
    from private.enterprise_product_orders_v2 o
    left join lateral (
      select d.state,d.acknowledged_at
      from private.enterprise_product_delivery_events_v2 d
      where d.order_id=o.id order by d.id desc limit 1
    ) e on true
    where o.cancelled_at is null
      and exists (select 1 from private.enterprise_product_order_lines_v2 l where l.order_id=o.id);
end;
$$;
revoke all on function public.admin_enterprise_product_delivery_workload_v2()
  from public,anon,authenticated,service_role;
grant execute on function public.admin_enterprise_product_delivery_workload_v2() to authenticated;
