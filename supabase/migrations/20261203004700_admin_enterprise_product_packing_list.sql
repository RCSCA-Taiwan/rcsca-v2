create function public.admin_enterprise_product_packing_list_v2(p_order uuid)
returns table (
  reservation_id uuid, batch_id uuid, title text, source text,
  batch text, quantity integer, expires_on date
)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;

  return query
  with reserved_lines as (
    select r.id,c.title
    from private.enterprise_product_orders_v2 o
    join private.enterprise_product_order_lines_v2 l on l.order_id=o.id
    join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id and r.user_id=o.user_id
    join public.reward_catalog c on c.id=r.reward_id
    where o.id=p_order and o.cancelled_at is null and o.dispatched_at is null and r.released_at is null
  )
  select l.id,r.id,l.title,'enterprise'::text,r.physical_batch_label,a.quantity,r.physical_expires_on
  from reserved_lines l
  join public.enterprise_stock_allocations_v2 a on a.reservation_id=l.id
  join public.enterprise_share_receipts r on r.id=a.receipt_id
  union all
  select l.id,i.contribution_id,l.title,'member_gift'::text,i.received_batch,i.quantity,i.expires_on
  from reserved_lines l
  join private.group_buy_reward_allocations_v2 a on a.reservation_id=l.id and a.released_at is null
  join private.group_buy_reward_inventory_v2 i on i.contribution_id=a.contribution_id
  order by 3,7 nulls last,1,4,2;
end;
$$;
revoke all on function public.admin_enterprise_product_packing_list_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_enterprise_product_packing_list_v2(uuid) to authenticated;
