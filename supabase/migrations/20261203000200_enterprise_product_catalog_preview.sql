-- Shared availability used by the member catalog and future checkout.
create function private.enterprise_product_catalog_items_v2()
returns table (reward_id uuid, title text, point_cost integer, available_quantity bigint)
language sql stable security invoker set search_path=''
as $$
  select c.id, c.title, c.point_cost, sum(s.available_quantity)
  from private.enterprise_product_catalog_v2 d
  join public.reward_catalog c on c.id=d.reward_id
  join public.enterprise_reward_stock_catalog_v2 l on l.reward_id=c.id
  join public.enterprise_reward_stock_v2 s on s.receipt_id=l.receipt_id
  join public.enterprise_share_receipts r on r.id=s.receipt_id and r.plan_id=d.plan_id
  join public.enterprise_share_plans p on p.id=r.plan_id
  where c.status='draft' and c.fulfillment_type='delivery'
    and c.point_cost=s.points_per_unit and c.point_cost>0
    and p.resource_type='product' and p.status in ('accepted','completed')
    and r.kind='physical_stock' and r.verified_at is not null and r.verified_by is not null
    and s.available_quantity>0
    and (r.physical_expires_on is null or r.physical_expires_on>=(now() at time zone 'Asia/Taipei')::date)
    and (p.valid_from is null or p.valid_from<=(now() at time zone 'Asia/Taipei')::date)
    and (p.valid_until is null or p.valid_until>=(now() at time zone 'Asia/Taipei')::date)
    and (c.starts_at is null or c.starts_at<=now())
    and (c.ends_at is null or c.ends_at>now())
  group by c.id,c.title,c.point_cost
$$;

revoke all on function private.enterprise_product_catalog_items_v2()
  from public,anon,authenticated,service_role;

create function public.admin_preview_enterprise_product_catalog_v2()
returns table (reward_id uuid, title text, point_cost integer, available_quantity bigint)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;
  return query
    select i.reward_id,i.title,i.point_cost,i.available_quantity
    from private.enterprise_product_catalog_items_v2() i
    order by i.title,i.reward_id;
end;
$$;

revoke all on function public.admin_preview_enterprise_product_catalog_v2()
  from public,anon,authenticated,service_role;
grant execute on function public.admin_preview_enterprise_product_catalog_v2() to authenticated;
