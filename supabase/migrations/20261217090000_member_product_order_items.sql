create function public.member_product_order_items_v2(p_order uuid)
returns table (title text, quantity integer, points integer, returned bigint, remaining bigint)
language sql stable security definer set search_path=''
as $$
  select c.title,r.quantity,p.points,
    case when o.dispatched_at is not null then coalesce(return_totals.quantity,0) end,
    case when o.dispatched_at is not null then r.quantity-coalesce(return_totals.quantity,0) end
  from private.enterprise_product_orders_v2 o
  join private.enterprise_product_order_lines_v2 l on l.order_id=o.id
  join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id and r.user_id=o.user_id
  join private.enterprise_product_points_v2 p on p.reservation_id=r.id
  join public.reward_catalog c on c.id=r.reward_id
  left join lateral (
    select sum(q.returned) as quantity
    from private.enterprise_product_return_quantities_v2 q
    where q.order_id=o.id and q.reservation_id=r.id and o.dispatched_at is not null
  ) return_totals on true
  where o.id=p_order and o.user_id=auth.uid()
  order by c.title,r.id
$$;
revoke all on function public.member_product_order_items_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.member_product_order_items_v2(uuid) to authenticated;
