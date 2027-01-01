create table private.enterprise_product_tracking_corrections_v2 (
  order_id uuid not null references private.enterprise_product_orders_v2(id),
  operation_id uuid not null,
  actor_id uuid not null references auth.users(id),
  previous_tracking text not null,
  new_tracking text not null,
  reason text not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (order_id,operation_id)
);
alter table private.enterprise_product_tracking_corrections_v2 enable row level security;
revoke all on private.enterprise_product_tracking_corrections_v2 from public,anon,authenticated,service_role;

create function public.admin_correct_product_tracking_v2(
  p_order uuid,p_operation uuid,p_expected text,p_tracking text,p_reason text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_order private.enterprise_product_orders_v2%rowtype;
  v_previous private.enterprise_product_tracking_corrections_v2%rowtype;
  v_tracking text := btrim(p_tracking);
  v_reason text := btrim(p_reason);
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_operation is null or coalesce(length(v_tracking),0) not between 1 and 180
    or coalesce(length(v_reason),0) not between 1 and 500 or v_tracking=p_expected then
    raise exception 'invalid_product_tracking_correction';
  end if;

  select * into v_order from private.enterprise_product_orders_v2 where id=p_order for update;
  if not found or v_order.dispatched_at is null then raise exception 'product_order_not_dispatched'; end if;
  select * into v_previous from private.enterprise_product_tracking_corrections_v2
    where order_id=p_order and operation_id=p_operation;
  if found then
    if (v_previous.actor_id,v_previous.previous_tracking,v_previous.new_tracking,v_previous.reason)
      is distinct from (v_actor,p_expected,v_tracking,v_reason) then
      raise exception 'product_tracking_correction_mismatch';
    end if;
    return;
  end if;

  if coalesce(private.enterprise_product_delivery_state_v2(p_order),'dispatched')
      not in ('dispatched','delivery_exception') then raise exception 'product_tracking_correction_closed'; end if;
  if v_order.tracking_reference is distinct from p_expected then raise exception 'product_tracking_changed'; end if;

  insert into private.enterprise_product_tracking_corrections_v2
    (order_id,operation_id,actor_id,previous_tracking,new_tracking,reason)
  values(p_order,p_operation,v_actor,p_expected,v_tracking,v_reason);
  update private.enterprise_product_orders_v2 set tracking_reference=v_tracking where id=p_order;
end;
$$;
revoke all on function public.admin_correct_product_tracking_v2(uuid,uuid,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_correct_product_tracking_v2(uuid,uuid,text,text,text) to authenticated;

create function public.admin_product_tracking_corrections_v2(p_order uuid)
returns table (operation_id uuid,previous_tracking text,new_tracking text,reason text,created_at timestamptz)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  return query select c.operation_id,c.previous_tracking,c.new_tracking,c.reason,c.created_at
  from private.enterprise_product_tracking_corrections_v2 c where c.order_id=p_order
  order by c.created_at desc,c.operation_id limit 100;
end;
$$;
revoke all on function public.admin_product_tracking_corrections_v2(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_product_tracking_corrections_v2(uuid) to authenticated;
