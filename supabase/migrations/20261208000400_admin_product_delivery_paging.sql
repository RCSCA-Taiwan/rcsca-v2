create function public.admin_enterprise_product_delivery_page_v2(
  p_filter text,p_lookup text,p_offset integer,p_limit integer
)
returns table (
  reservation_id uuid,title text,quantity bigint,points bigint,status text,tracking_reference text
)
language plpgsql stable security definer set search_path=''
as $$
declare
  v_lookup text := nullif(btrim(p_lookup),'');
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_filter is null or p_filter not in ('all','exceptions','unacknowledged','returns')
    or length(v_lookup)>180 then raise exception 'invalid_product_delivery_queue_filter'; end if;

  if p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 101 then
    raise exception 'invalid_product_delivery_queue_page';
  end if;

  return query
  with matching_orders as (
    select o.id,o.tracking_reference,o.created_at,
      case when o.cancelled_at is not null then 'cancelled'
           when o.dispatched_at is null then 'reserved'
           when e.state is null or e.state='delivery_resumed' then 'dispatched'
           else e.state end as order_status,
      e.acknowledged_at
    from private.enterprise_product_orders_v2 o
    left join lateral (
      select d.state,d.acknowledged_at from private.enterprise_product_delivery_events_v2 d
      where d.order_id=o.id order by d.id desc limit 1
    ) e on true
    where (v_lookup is null or o.id::text=lower(v_lookup) or o.tracking_reference=v_lookup)
      and exists (select 1 from private.enterprise_product_order_lines_v2 l where l.order_id=o.id)
  ), queue as (
    select m.*,
      case when m.order_status in ('delivery_exception','return_received') then 0
           when m.order_status='reserved' then 1 else 2 end as priority
    from matching_orders m
    where p_filter='all'
      or (p_filter='exceptions' and m.order_status='delivery_exception')
      or (p_filter='unacknowledged' and m.order_status='delivery_exception' and m.acknowledged_at is null)
      or (p_filter='returns' and m.order_status='return_received')
    order by priority,m.created_at desc,m.id
    limit p_limit offset p_offset
  )
  select q.id,string_agg(c.title,'、' order by c.title,c.id),sum(r.quantity),sum(p.points),
    q.order_status,q.tracking_reference
  from queue q
  join private.enterprise_product_order_lines_v2 l on l.order_id=q.id
  join private.enterprise_product_points_v2 p on p.reservation_id=l.reservation_id
  join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id
  join public.reward_catalog c on c.id=r.reward_id
  group by q.id,q.order_status,q.tracking_reference,q.priority,q.created_at
  order by q.priority,q.created_at desc,q.id;
end;
$$;
revoke all on function public.admin_enterprise_product_delivery_page_v2(text,text,integer,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_enterprise_product_delivery_page_v2(text,text,integer,integer) to authenticated;

create or replace function public.admin_enterprise_product_delivery_queue_v2(
  p_filter text,p_lookup text default null
)
returns table (
  reservation_id uuid,title text,quantity bigint,points bigint,status text,tracking_reference text
)
language sql stable security invoker set search_path=''
as $$
  select * from public.admin_enterprise_product_delivery_page_v2(p_filter,p_lookup,0,100);
$$;
