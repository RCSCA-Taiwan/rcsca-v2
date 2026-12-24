create function public.admin_product_order_source_batches_v2(p_order uuid)
returns table (
  reservation_id uuid, batch_source text, batch_id uuid, title text, batch text,
  expires_on date, quantity integer, returned integer, restocked integer
)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  return query
    select q.reservation_id,q.batch_source,q.batch_id,q.title,q.batch,q.expires_on,
      q.quantity,q.returned,q.restocked
    from private.enterprise_product_return_quantities_v2 q
    where q.order_id=p_order
    order by q.title,q.reservation_id,q.batch_source,q.batch_id;
end;
$$;

revoke all on function public.admin_product_order_source_batches_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_product_order_source_batches_v2(uuid) to authenticated;
