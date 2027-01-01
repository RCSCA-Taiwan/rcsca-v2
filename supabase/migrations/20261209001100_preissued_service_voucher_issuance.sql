-- Internal intake for confirmed service capacity. The operation UUID supports
-- retries and is independent of the private voucher serial.
create or replace function public.enterprise_confirmed_service_intake_v2(
  p_receipt uuid,
  p_reward uuid,
  p_operation uuid,
  p_actor uuid,
  p_service_kind text,
  p_booking_conditions text,
  p_included_services text
)
returns uuid
language plpgsql security invoker set search_path=''
as $$
declare
  v_reward public.reward_catalog%rowtype;
  v_receipt public.enterprise_share_receipts%rowtype;
  v_plan public.enterprise_share_plans%rowtype;
  v_plan_id uuid;
  v_existing public.enterprise_service_vouchers%rowtype;
  v_mapped_reward uuid;
  v_provider_expiry date;
  v_booking text := nullif(btrim(coalesce(p_booking_conditions, '')), '');
  v_included text := nullif(btrim(coalesce(p_included_services, '')), '');
begin
  if p_operation is null or p_actor is null or v_booking is null or v_included is null
     or p_service_kind is null or p_service_kind not in ('photography','lodging','appointment','event','other') then
    raise exception 'Invalid service intake details';
  end if;

  select * into v_reward from public.reward_catalog where id=p_reward for update;
  if not found then raise exception 'Unknown service catalog item'; end if;

  select plan_id into v_plan_id from public.enterprise_share_receipts where id=p_receipt;
  if not found then raise exception 'Unknown service receipt'; end if;

  -- Match physical intake's plan-before-receipt locking order.
  select * into strict v_plan from public.enterprise_share_plans where id=v_plan_id for share;
  select * into strict v_receipt from public.enterprise_share_receipts where id=p_receipt for update;
  if v_receipt.plan_id<>v_plan_id then raise exception 'Service receipt changed'; end if;

  select reward_id into v_mapped_reward
    from public.enterprise_service_catalog_v2 where receipt_id=p_receipt;

  select * into v_existing from public.enterprise_service_vouchers where id=p_operation;
  if found then
    if v_existing.receipt_id is distinct from p_receipt or v_mapped_reward is distinct from p_reward
       or v_existing.service_kind is distinct from p_service_kind
       or v_existing.booking_conditions is distinct from v_booking
       or v_existing.included_services is distinct from v_included then
      raise exception 'Service intake request mismatch';
    end if;
    return v_existing.id;
  end if;

  if v_mapped_reward is not null and v_mapped_reward<>p_reward then
    raise exception 'Service receipt already mapped';
  end if;

  if v_receipt.kind='preissued_voucher' then
    select expires_on into v_provider_expiry from private.enterprise_preissued_service_credentials_v2
      where receipt_id=p_receipt and enterprise_id=v_plan.enterprise_id;
    if not found or v_provider_expiry<(now() at time zone 'Asia/Taipei')::date
       or v_provider_expiry<v_plan.valid_from then raise exception 'Service receipt not eligible'; end if;
  end if;
  if v_receipt.kind not in ('confirmed_service_capacity','preissued_voucher') or v_receipt.verified_at is null
     or v_receipt.verified_by is null or v_plan.resource_type<>'service'
     or v_plan.status not in ('accepted','completed') or v_plan.approved_points is null then
    raise exception 'Service receipt not eligible';
  end if;

  -- Intake stays separate from the live legacy service checkout.
  if v_reward.status<>'draft' or v_reward.fulfillment_type<>'service'
     or v_reward.enterprise_id is distinct from v_plan.enterprise_id
     or v_reward.point_cost<>v_plan.approved_points then
    raise exception 'Service catalog item not eligible';
  end if;

  if v_mapped_reward is null then
    insert into public.enterprise_service_catalog_v2(receipt_id,reward_id,linked_by)
    values(p_receipt,p_reward,p_actor);
  end if;

  insert into public.enterprise_service_vouchers(
    id,receipt_id,serial_number,service_kind,valid_from,valid_until,booking_conditions,included_services
  )
  values(
    p_operation,p_receipt,gen_random_uuid()::text,p_service_kind,
    v_plan.valid_from,least(v_plan.valid_until,v_provider_expiry),v_booking,v_included
  );
  return p_operation;
end;
$$;

create or replace function public.admin_confirmed_service_receipts_v2()
returns table(receipt_id uuid, title text, enterprise_name text, verified_quantity integer, entered_quantity bigint)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;

  return query
  select r.id,p.title || case when r.kind='preissued_voucher' then '（預供電子憑證）' else '' end,coalesce(e.display_name,e.legal_name),r.quantity,v.entered
  from public.enterprise_share_receipts r
  join public.enterprise_share_plans p on p.id=r.plan_id
  join public.enterprises e on e.id=p.enterprise_id
  cross join lateral (
    select count(*) as entered from public.enterprise_service_vouchers sv where sv.receipt_id=r.id
  ) v
  where (r.kind='confirmed_service_capacity' or (r.kind='preissued_voucher' and exists (
    select 1 from private.enterprise_preissued_service_credentials_v2 c where c.receipt_id=r.id
      and c.expires_on>=(now() at time zone 'Asia/Taipei')::date and c.expires_on>=coalesce(p.valid_from,c.expires_on)
  ))) and r.verified_at is not null
    and r.verified_by is not null and p.resource_type='service'
    and p.status in ('accepted','completed') and p.approved_points is not null
    and v.entered<r.quantity
  order by r.verified_at desc,r.id
  limit 100;
end;
$$;

create or replace function public.admin_confirmed_service_intake_v2(
  p_receipt uuid, p_operation uuid, p_service_kind text,
  p_booking_conditions text, p_included_services text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_plan public.enterprise_share_plans%rowtype;
  v_reward uuid;
  v_existing boolean;
begin
  if v_actor is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;
  if p_receipt is null or p_operation is null
     or length(p_booking_conditions)>4000 or length(p_included_services)>4000 then
    raise exception 'Invalid service intake details';
  end if;

  -- Serialize draft creation and audit insertion for the same receipt.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('confirmed-service-intake:'||p_receipt::text,0)
  );

  select l.reward_id into v_reward
    from public.enterprise_service_catalog_v2 l where l.receipt_id=p_receipt;

  if v_reward is null then
    select p.* into v_plan
    from public.enterprise_share_receipts r
    join public.enterprise_share_plans p on p.id=r.plan_id
    where r.id=p_receipt and r.kind in ('confirmed_service_capacity','preissued_voucher')
      and r.verified_at is not null and r.verified_by is not null
      and p.resource_type='service' and p.status in ('accepted','completed') and p.approved_points is not null;
    if not found then raise exception 'Service receipt not eligible'; end if;

    insert into public.reward_catalog(enterprise_id,category,title,point_cost,status,fulfillment_type)
    values(v_plan.enterprise_id,'daily',v_plan.title,v_plan.approved_points,'draft','service')
    returning id into v_reward;
  end if;

  select exists(select 1 from public.enterprise_service_vouchers where id=p_operation) into v_existing;
  perform public.enterprise_confirmed_service_intake_v2(
    p_receipt,v_reward,p_operation,v_actor,p_service_kind,p_booking_conditions,p_included_services
  );
  if not v_existing then
    insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id,note)
    values(v_actor,'admin','confirmed_service_intake_v2','enterprise_service_voucher',p_operation::text,p_receipt::text);
  end if;
end;
$$;

create or replace view private.enterprise_service_available_vouchers_v2 with (security_invoker=true) as
select v.id as voucher_id,c.id as reward_id,least(v.valid_until,p.valid_until) as expires_on
from public.enterprise_service_vouchers v
join public.enterprise_service_catalog_v2 l on l.receipt_id=v.receipt_id
join public.reward_catalog c on c.id=l.reward_id
join public.enterprise_share_receipts r on r.id=v.receipt_id
join public.enterprise_share_plans p on p.id=r.plan_id
where v.status='available'
  and (r.kind='confirmed_service_capacity' or (r.kind='preissued_voucher' and exists (
    select 1 from private.enterprise_preissued_service_credentials_v2 pc where pc.receipt_id=r.id
  ))) and r.verified_at is not null and r.verified_by is not null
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


alter table private.enterprise_preissued_service_credentials_v2
  add column first_revealed_at timestamptz;

create function private.guard_revealed_service_credential_v2()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if old.status='issued' and new.status='cancelled' and exists (
    select 1 from private.enterprise_preissued_service_credentials_v2
    where receipt_id=old.receipt_id and first_revealed_at is not null
  ) then raise exception 'preissued_service_credential_already_revealed'; end if;
  return new;
end;
$$;
create trigger guard_revealed_service_credential_v2
  before update of status on public.enterprise_service_vouchers
  for each row execute function private.guard_revealed_service_credential_v2();
revoke all on function private.guard_revealed_service_credential_v2() from public,anon,authenticated,service_role;

create function public.member_reveal_preissued_service_credential_v2(p_issuance uuid)
returns text language plpgsql security definer set search_path=''
as $$
declare
  v_receipt uuid;
  v_code text;
begin
  -- Serialize disclosure with cancellation on the same voucher row.
  select v.receipt_id into v_receipt
  from private.enterprise_service_issuances_v2 i
  join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  where i.id=p_issuance and i.user_id=auth.uid() and a.released_at is null
    and v.status='issued' and v.valid_until>=(now() at time zone 'Asia/Taipei')::date
    and coalesce(v.valid_from,'-infinity'::date)<=(now() at time zone 'Asia/Taipei')::date
    and exists(select 1 from private.enterprise_preissued_service_credentials_v2 c where c.receipt_id=v.receipt_id)
  for update of v;
  if not found then raise exception 'preissued_service_credential_unavailable'; end if;

  update private.enterprise_preissued_service_credentials_v2
    set first_revealed_at=coalesce(first_revealed_at,clock_timestamp())
    where receipt_id=v_receipt returning provider_code into v_code;
  return v_code;
end;
$$;

create function public.member_enterprise_service_voucher_details_v3()
returns table (
  issuance_id uuid,title text,points integer,status text,valid_until date,
  serial_number text,booking_conditions text,included_services text,valid_from date,
  booking_enabled boolean,preissued boolean
)
language sql stable security definer set search_path=''
as $$
  select d.issuance_id,d.title,d.points,d.status,d.valid_until,d.serial_number,
    d.booking_conditions,d.included_services,d.valid_from,d.booking_enabled,p.receipt_id is not null
  from public.member_enterprise_service_voucher_details_v2() d
  join public.enterprise_service_assignments_v2 a on a.issuance_id=d.issuance_id
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  left join private.enterprise_preissued_service_credentials_v2 p on p.receipt_id=v.receipt_id
  order by a.assigned_at desc,d.issuance_id;
$$;
revoke all on function public.member_reveal_preissued_service_credential_v2(uuid),
  public.member_enterprise_service_voucher_details_v3() from public,anon,authenticated,service_role;
grant execute on function public.member_reveal_preissued_service_credential_v2(uuid),
  public.member_enterprise_service_voucher_details_v3() to authenticated;
