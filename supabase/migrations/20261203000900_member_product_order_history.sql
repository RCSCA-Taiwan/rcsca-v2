create function public.member_enterprise_product_orders_v2()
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
         when o.dispatched_at is not null then 'dispatched' else 'reserved' end,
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
revoke all on function public.member_enterprise_product_orders_v2() from public,anon,authenticated,service_role;
grant execute on function public.member_enterprise_product_orders_v2() to authenticated;
