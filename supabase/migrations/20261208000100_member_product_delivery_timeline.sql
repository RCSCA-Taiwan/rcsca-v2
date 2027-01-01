create function public.member_product_delivery_timeline_v2(p_order uuid)
returns table (event_type text, occurred_at timestamptz)
language sql stable security definer set search_path=''
as $$
  select timeline.event_type,timeline.occurred_at
  from private.enterprise_product_orders_v2 o
  cross join lateral (
    select 'dispatched'::text as event_type,o.dispatched_at as occurred_at,0::bigint as sequence
    where o.dispatched_at is not null
    union all
    select case
      when e.state='delivery_exception' and e.actor_id=o.user_id then 'member_issue_reported'
      when e.state='delivery_exception' then 'delivery_exception'
      when e.state='delivery_resumed' then 'delivery_resumed'
      when e.state='delivered' then 'delivered'
      when e.state='return_received' then 'return_received'
      when e.state='return_partial' then 'return_partial'
      when e.state in ('return_restocked','return_refunded','return_inspected') then 'return_completed'
    end,e.created_at,e.id
    from private.enterprise_product_delivery_events_v2 e
    where e.order_id=o.id
  ) timeline
  where o.id=p_order and o.user_id=auth.uid() and timeline.event_type is not null
  order by timeline.sequence desc
  limit 100;
$$;
revoke all on function public.member_product_delivery_timeline_v2(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.member_product_delivery_timeline_v2(uuid) to authenticated;
