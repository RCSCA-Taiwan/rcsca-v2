-- Keep inventory-backed draft rewards outside the legacy checkout.
create function private.guard_confirmed_service_catalog_v2()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if exists (select 1 from public.enterprise_service_catalog_v2 where reward_id=old.id)
     and (new.status<>'draft' or new.fulfillment_type<>'service'
          or new.enterprise_id is distinct from old.enterprise_id
          or new.point_cost is distinct from old.point_cost) then
    raise exception 'service_inventory_catalog_locked';
  end if;
  return new;
end;
$$;

create index enterprise_service_catalog_reward_v2
  on public.enterprise_service_catalog_v2(reward_id);
create trigger guard_confirmed_service_catalog_v2
  before update of status,fulfillment_type,enterprise_id,point_cost on public.reward_catalog
  for each row execute function private.guard_confirmed_service_catalog_v2();
revoke all on function private.guard_confirmed_service_catalog_v2()
  from public,anon,authenticated,service_role;

create function public.admin_confirmed_service_receipts_v2()
returns table(receipt_id uuid, title text, enterprise_name text, verified_quantity integer, entered_quantity bigint)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;

  return query
  select r.id,p.title,coalesce(e.display_name,e.legal_name),r.quantity,v.entered
  from public.enterprise_share_receipts r
  join public.enterprise_share_plans p on p.id=r.plan_id
  join public.enterprises e on e.id=p.enterprise_id
  cross join lateral (
    select count(*) as entered from public.enterprise_service_vouchers sv where sv.receipt_id=r.id
  ) v
  where r.kind='confirmed_service_capacity' and r.verified_at is not null
    and r.verified_by is not null and p.resource_type='service'
    and p.status in ('accepted','completed') and p.approved_points is not null
    and v.entered<r.quantity
  order by r.verified_at desc,r.id
  limit 100;
end;
$$;

create function public.admin_confirmed_service_intake_v2(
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
    where r.id=p_receipt and r.kind='confirmed_service_capacity'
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

revoke all on function public.admin_confirmed_service_receipts_v2(),
  public.admin_confirmed_service_intake_v2(uuid,uuid,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_confirmed_service_receipts_v2(),
  public.admin_confirmed_service_intake_v2(uuid,uuid,text,text,text) to authenticated;
