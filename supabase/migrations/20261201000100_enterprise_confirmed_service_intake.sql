-- Internal intake for confirmed service capacity. The operation UUID supports
-- retries and is independent of the private voucher serial.
create function public.enterprise_confirmed_service_intake_v2(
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

  if v_receipt.kind<>'confirmed_service_capacity' or v_receipt.verified_at is null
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
    v_plan.valid_from,v_plan.valid_until,v_booking,v_included
  );
  return p_operation;
end;
$$;

revoke all on function public.enterprise_confirmed_service_intake_v2(uuid,uuid,uuid,uuid,text,text,text)
  from public,anon,authenticated,service_role;
