create function public.admin_enterprise_product_delivery_v2(p_order uuid)
returns table (recipient text,phone text,address text,fee_ntd integer)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;

  return query
  select d.recipient,d.phone,d.address,d.fee_ntd
  from private.enterprise_product_delivery_v2 d
  join private.enterprise_product_orders_v2 o on o.id=d.order_id
  where d.order_id=p_order and o.cancelled_at is null;
end;
$$;
revoke all on function public.admin_enterprise_product_delivery_v2(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_enterprise_product_delivery_v2(uuid) to authenticated;
