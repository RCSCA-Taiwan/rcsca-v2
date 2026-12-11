alter table private.enterprise_product_delivery_events_v2
  drop constraint enterprise_product_delivery_events_v2_state_check,
  add constraint enterprise_product_delivery_events_v2_state_check check (
    state in ('delivered','delivery_exception','delivery_resumed','return_received','return_restocked','return_refunded','return_inspected','return_partial')
    and ((state in ('return_inspected','return_partial'))=(restocked_reservations is not null))
    and ((state='return_partial')=(returned_reservations is not null))
  );

create or replace function public.admin_record_product_delivery_event_v2(
  p_order uuid,p_operation uuid,p_state text,p_note text,p_expected_event text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_dispatched_at timestamptz;
  v_previous private.enterprise_product_delivery_events_v2%rowtype;
  v_state text;
  v_event_id text;
  v_note text := btrim(p_note);
begin
  if v_actor is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;
  if p_operation is null or p_state is null
    or p_state not in ('delivered','delivery_exception','delivery_resumed','return_received')
    or coalesce(length(v_note),0) not between 1 and 500 then
    raise exception 'invalid_product_delivery_event';
  end if;

  select dispatched_at into v_dispatched_at
  from private.enterprise_product_orders_v2 where id=p_order for update;
  if v_dispatched_at is null then raise exception 'product_order_not_dispatched'; end if;

  select * into v_previous from private.enterprise_product_delivery_events_v2
  where order_id=p_order and operation_id=p_operation;
  if found then
    if v_previous.actor_id<>v_actor or v_previous.state<>p_state or v_previous.note<>v_note then
      raise exception 'product_delivery_event_mismatch';
    end if;
    return;
  end if;

  select state,id::text into v_state,v_event_id from private.enterprise_product_delivery_events_v2
  where order_id=p_order order by id desc limit 1;
  if v_event_id is distinct from p_expected_event then raise exception 'product_delivery_event_changed'; end if;
  if not (case p_state
    when 'delivered' then coalesce(v_state,'delivery_resumed') in ('delivery_resumed','delivery_exception')
    when 'delivery_exception' then coalesce(v_state,'delivery_resumed') in ('delivery_resumed','delivered')
    else v_state is not distinct from 'delivery_exception'
  end) then
    raise exception 'invalid_product_delivery_transition';
  end if;

  insert into private.enterprise_product_delivery_events_v2(order_id,operation_id,actor_id,state,note)
  values(p_order,p_operation,v_actor,p_state,v_note);
end;
$$;
