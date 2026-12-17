create function private.member_enterprise_product_orders_matching_v2(p_order uuid)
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
  where o.user_id=v_user and (p_order is null or o.id=p_order)
  group by o.id,d.fee_ntd
  order by o.created_at desc,o.id
  limit 50;
end;
$$;
revoke all on function private.member_enterprise_product_orders_matching_v2(uuid) from public,anon,authenticated,service_role;

create function public.member_enterprise_product_order_history_v3(p_order uuid)
returns table (
  order_id uuid,title text,quantity bigint,points bigint,fee_ntd integer,
  status text,tracking_reference text,created_at timestamptz,point_refunds jsonb
)
language sql stable security definer set search_path=''
as $$
  select o.order_id,o.title,o.quantity,o.points,o.fee_ntd,o.status,
    o.tracking_reference,o.created_at,coalesce(refund.entries,'[]'::jsonb)
  from private.member_enterprise_product_orders_matching_v2(p_order) o
  left join lateral (
    select jsonb_agg(jsonb_build_object('points',r.points,'expires_at',r.expires_at,'items',r.items)
      order by r.expires_at) as entries
    from (
      select sum(i.points) as points,i.expires_at,
        jsonb_agg(jsonb_build_object('title',i.title,'quantity',i.quantity,'points',i.points)
          order by i.title,i.reservation_id) as items
      from (
        select c.title,r.id as reservation_id,t.expires_at,sum(refund.quantity) as quantity,sum(t.points) as points
        from private.enterprise_product_order_lines_v2 l
        join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id and r.user_id=auth.uid()
        join public.reward_catalog c on c.id=r.reward_id
        cross join lateral (
          select r.id as source_id,'enterprise_product_refund_v2'::text as source_type,r.quantity
          union all
          select i.id,'enterprise_product_installment_refund_v2',i.quantity
          from private.enterprise_product_return_items_v2 i
          where i.reservation_id=r.id
        ) refund
        join public.point_transactions t on t.source_id=refund.source_id and t.source_type=refund.source_type
        where l.order_id=o.order_id and t.user_id=auth.uid() and t.tx_type='adjust' and t.points>0
        group by c.title,r.id,t.expires_at
      ) i
      group by i.expires_at
    ) r
  ) refund on o.status in ('cancelled','return_restocked','return_refunded','return_inspected','return_partial',
    'return_installment','return_complete')
  order by o.created_at desc,o.order_id;
$$;
revoke all on function public.member_enterprise_product_order_history_v3(uuid) from public,anon,authenticated,service_role;
grant execute on function public.member_enterprise_product_order_history_v3(uuid) to authenticated;

create or replace function public.member_enterprise_product_orders_v2()
returns table (
  order_id uuid, title text, quantity bigint, points bigint, fee_ntd integer,
  status text, tracking_reference text, created_at timestamptz
)
language sql stable security definer set search_path=''
as $$
  select * from private.member_enterprise_product_orders_matching_v2(null)
$$;

create or replace function public.member_enterprise_product_order_history_v2()
returns table (
  order_id uuid,title text,quantity bigint,points bigint,fee_ntd integer,
  status text,tracking_reference text,created_at timestamptz,point_refunds jsonb
)
language sql stable security definer set search_path=''
as $$
  select * from public.member_enterprise_product_order_history_v3(null)
$$;
