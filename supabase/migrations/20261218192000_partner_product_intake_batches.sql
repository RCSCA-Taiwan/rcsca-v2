create function public.partner_product_intake_batches_v2(p_plan uuid)
returns table(verified_on date, received_quantity integer)
language sql stable security definer set search_path=''
as $$
  select (r.verified_at at time zone 'Asia/Taipei')::date,s.received_quantity
  from public.enterprise_share_plans p
  join public.enterprise_share_receipts r on r.plan_id=p.id
  join public.enterprise_reward_stock_v2 s on s.receipt_id=r.id
  where p.id=p_plan and p.resource_type='product' and p.status in ('accepted','completed')
    and private.partner_offer_member(p.enterprise_id,false)
    and r.kind='physical_stock' and r.verified_at is not null and r.verified_by is not null
  order by r.verified_at desc,r.id
$$;
revoke all on function public.partner_product_intake_batches_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.partner_product_intake_batches_v2(uuid) to authenticated;
