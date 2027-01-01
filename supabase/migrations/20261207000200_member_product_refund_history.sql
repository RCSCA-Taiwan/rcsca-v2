create function public.member_enterprise_product_order_history_v2()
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
    select jsonb_agg(jsonb_build_object('points',r.points,'expires_at',r.expires_at)
      order by r.expires_at) as entries
    from (
      select sum(t.points) as points,t.expires_at
      from private.enterprise_product_order_lines_v2 l
      join public.point_transactions t on t.source_id=l.reservation_id
      where l.order_id=o.order_id and t.user_id=auth.uid()
        and t.source_type='enterprise_product_refund_v2' and t.tx_type='adjust'
        and t.points>0
      group by t.expires_at
    ) r
  ) refund on o.status in ('cancelled','return_restocked','return_refunded','return_inspected')
  order by o.created_at desc,o.order_id;
$$;
revoke all on function public.member_enterprise_product_order_history_v2()
  from public,anon,authenticated,service_role;
grant execute on function public.member_enterprise_product_order_history_v2() to authenticated;
