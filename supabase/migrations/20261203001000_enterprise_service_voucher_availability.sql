create view private.enterprise_service_available_vouchers_v2 with (security_invoker=true) as
select v.id as voucher_id,c.id as reward_id,least(v.valid_until,p.valid_until) as expires_on
from public.enterprise_service_vouchers v
join public.enterprise_service_catalog_v2 l on l.receipt_id=v.receipt_id
join public.reward_catalog c on c.id=l.reward_id
join public.enterprise_share_receipts r on r.id=v.receipt_id
join public.enterprise_share_plans p on p.id=r.plan_id
where v.status='available'
  and r.kind='confirmed_service_capacity' and r.verified_at is not null and r.verified_by is not null
  and p.resource_type='service' and p.status in ('accepted','completed')
  and c.status='draft' and c.fulfillment_type='service'
  and c.enterprise_id=p.enterprise_id and c.point_cost=p.approved_points and c.point_cost>0
  and (c.starts_at is null or c.starts_at<=now()) and (c.ends_at is null or c.ends_at>now())
  and (greatest(v.valid_from,p.valid_from) is null or greatest(v.valid_from,p.valid_from)<=(now() at time zone 'Asia/Taipei')::date)
  and (least(v.valid_until,p.valid_until) is null or least(v.valid_until,p.valid_until)>=(now() at time zone 'Asia/Taipei')::date)
  and not exists (
    select 1 from public.enterprise_service_assignments_v2 a
    where a.voucher_id=v.id and a.released_at is null
  );

revoke all on private.enterprise_service_available_vouchers_v2 from public,anon,authenticated,service_role;

-- The caller must assign the selected voucher within this transaction.
create function private.lock_enterprise_service_voucher_v2(p_reward uuid)
returns uuid language sql volatile security invoker set search_path=''
as $$
  select v.id
  from private.enterprise_service_available_vouchers_v2 a
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  where a.reward_id=p_reward and v.status='available'
  order by a.expires_on nulls last,v.id
  limit 1
  for update of v skip locked
$$;
revoke all on function private.lock_enterprise_service_voucher_v2(uuid)
  from public,anon,authenticated,service_role;
