create or replace function public.member_enterprise_product_order_history_v2()
returns table (
  order_id uuid,title text,quantity bigint,points bigint,fee_ntd integer,
  status text,tracking_reference text,created_at timestamptz,point_refunds jsonb
)
language sql stable security definer set search_path=''
as $$
  select o.order_id,o.title,o.quantity,o.points,o.fee_ntd,o.status,
    o.tracking_reference,o.created_at,coalesce(refund.entries,'[]'::jsonb)
  from public.member_enterprise_product_orders_v2() o
  left join lateral (
    select jsonb_agg(jsonb_build_object('points',r.points,'expires_at',r.expires_at,'items',r.items)
      order by r.expires_at) as entries
    from (
      select sum(t.points) as points,t.expires_at,
        jsonb_agg(jsonb_build_object('title',c.title,'quantity',reservation.quantity,'points',t.points)
          order by c.title,reservation.id) as items
      from private.enterprise_product_order_lines_v2 l
      join public.enterprise_stock_reservations_v2 reservation
        on reservation.id=l.reservation_id and reservation.user_id=auth.uid()
      join public.reward_catalog c on c.id=reservation.reward_id
      join public.point_transactions t on t.source_id=l.reservation_id
      where l.order_id=o.order_id and t.user_id=auth.uid()
        and t.source_type='enterprise_product_refund_v2' and t.tx_type='adjust'
        and t.points>0
      group by t.expires_at
    ) r
  ) refund on o.status in ('cancelled','return_restocked','return_refunded','return_inspected','return_partial')
  order by o.created_at desc,o.order_id;
$$;
