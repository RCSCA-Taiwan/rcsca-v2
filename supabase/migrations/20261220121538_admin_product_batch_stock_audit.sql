create function public.admin_product_batch_stock_audit_v2(p_receipt uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  result jsonb;
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;

  select jsonb_build_object(
    'received',s.received_quantity,
    'available',s.available_quantity,
    'allocations',coalesce((
      select jsonb_agg(to_jsonb(entry) order by entry.created_at desc,entry.reservation_id)
      from (
        select r.id as reservation_id,q.order_id,r.created_at,a.quantity,
          coalesce(q.returned,0) as returned,coalesce(q.restocked,0) as restocked,
          case when r.released_at is not null and coalesce(q.returned,0)=0 then a.quantity else 0 end as released
        from public.enterprise_stock_allocations_v2 a
        join public.enterprise_stock_reservations_v2 r on r.id=a.reservation_id
        left join private.enterprise_product_return_quantities_v2 q
          on (q.reservation_id,q.batch_source,q.batch_id)=(a.reservation_id,'enterprise',a.receipt_id)
        where a.receipt_id=s.receipt_id
      ) entry
    ),'[]'::jsonb)
  ) into result
  from public.enterprise_reward_stock_v2 s
  where s.receipt_id=p_receipt;
  return result;
end;
$$;

revoke all on function public.admin_product_batch_stock_audit_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_product_batch_stock_audit_v2(uuid) to authenticated;
