create function public.member_report_product_delivery_issue_v2(
  p_order uuid,p_operation uuid,p_note text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_order private.enterprise_product_orders_v2%rowtype;
  v_previous private.enterprise_product_delivery_events_v2%rowtype;
  v_state text;
  v_note text := btrim(p_note);
begin
  if v_actor is null then raise exception 'login_required'; end if;
  if p_operation is null or coalesce(length(v_note),0) not between 1 and 500 then
    raise exception 'invalid_product_delivery_event';
  end if;

  select * into v_order from private.enterprise_product_orders_v2
  where id=p_order and user_id=v_actor for update;
  if not found or v_order.dispatched_at is null then
    raise exception 'product_order_unavailable';
  end if;

  select * into v_previous from private.enterprise_product_delivery_events_v2
  where order_id=p_order and operation_id=p_operation;
  if found then
    if (v_previous.actor_id,v_previous.state,v_previous.note)
      is distinct from (v_actor,'delivery_exception'::text,v_note) then
      raise exception 'product_delivery_event_mismatch';
    end if;
    return;
  end if;

  select state into v_state from private.enterprise_product_delivery_events_v2
  where order_id=p_order order by id desc limit 1;
  if coalesce(v_state,'delivery_resumed') not in ('delivery_resumed','delivered') then
    raise exception 'invalid_product_delivery_transition';
  end if;

  insert into private.enterprise_product_delivery_events_v2(order_id,operation_id,actor_id,state,note)
  values(p_order,p_operation,v_actor,'delivery_exception',v_note);
end;
$$;
revoke all on function public.member_report_product_delivery_issue_v2(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.member_report_product_delivery_issue_v2(uuid,uuid,text) to authenticated;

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
  order by case
    when o.cancelled_at is null and o.dispatched_at is not null
      and private.enterprise_product_delivery_state_v2(o.id) in ('delivery_exception','return_received') then 0
    when o.cancelled_at is null and o.dispatched_at is null then 1
    else 2 end,o.created_at desc,o.id
  limit 100;
end;
$$;
