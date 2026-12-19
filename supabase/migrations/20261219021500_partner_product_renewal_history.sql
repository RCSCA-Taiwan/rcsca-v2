create function public.partner_product_renewal_history_v2(p_source uuid)
returns table(id uuid,period_year integer,period_quarter integer,status text)
language sql stable security definer set search_path=''
as $$
  select child.id,child.period_year,child.period_quarter::integer,child.status::text
  from public.enterprise_share_plans source
  join public.enterprise_share_plans child
    on child.renewed_from_plan_id=source.id and child.enterprise_id=source.enterprise_id
  where source.id=p_source and source.resource_type='product' and child.resource_type='product'
    and private.partner_offer_member(source.enterprise_id,false)
  order by child.period_year desc,child.period_quarter desc nulls last,child.created_at desc,child.id
$$;
revoke all on function public.partner_product_renewal_history_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.partner_product_renewal_history_v2(uuid) to authenticated;
