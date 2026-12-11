create function public.admin_confirmable_service_plans_v2()
returns table(plan_id uuid, title text, enterprise_name text, period_year integer,
              period_quarter integer, approved_points integer)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;

  return query
  select p.id,p.title,coalesce(e.display_name,e.legal_name),p.period_year,p.period_quarter,p.approved_points
  from public.enterprise_share_plans p
  join public.enterprises e on e.id=p.enterprise_id
  where p.resource_type='service' and p.status in ('accepted','completed')
    and p.approved_points is not null
    and (p.valid_until is null or p.valid_until >= (now() at time zone 'Asia/Taipei')::date)
  order by p.period_year desc,p.period_quarter desc nulls last,p.id
  limit 100;
end;
$$;

create function public.admin_verify_service_capacity_v2(
  p_plan uuid, p_operation uuid, p_quantity integer, p_reference text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_now timestamptz := statement_timestamp();
  v_reference text := btrim(coalesce(p_reference,''));
  v_receipt public.enterprise_share_receipts%rowtype;
begin
  if v_actor is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;
  if p_plan is null or p_operation is null or p_quantity is null or p_quantity<1
     or length(v_reference) not between 1 and 2000 then
    raise exception 'invalid_service_verification';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('service-capacity-verification:'||p_operation::text,0)
  );
  select * into v_receipt from public.enterprise_share_receipts where id=p_operation;
  if found then
    if v_receipt.plan_id is distinct from p_plan
       or v_receipt.kind<>'confirmed_service_capacity'
       or v_receipt.verified_by is distinct from v_actor
       or v_receipt.verified_at is null
       or v_receipt.quantity is distinct from p_quantity
       or v_receipt.reference_note is distinct from v_reference
       or not exists (select 1 from public.audit_logs
                      where action='service_capacity_verified_v2'
                        and subject_type='enterprise_share_receipt'
                        and subject_id=p_operation::text
                        and actor_user_id=v_actor) then
      raise exception 'service_verification_request_mismatch';
    end if;
    return v_receipt.id;
  end if;

  perform 1 from public.enterprise_share_plans p
  where p.id=p_plan and p.resource_type='service' and p.status in ('accepted','completed')
    and p.approved_points is not null
    and (p.valid_until is null or p.valid_until >= (v_now at time zone 'Asia/Taipei')::date)
  for share;
  if not found then raise exception 'service_plan_not_eligible'; end if;

  insert into public.enterprise_share_receipts(
    id,plan_id,quantity,kind,reference_note,received_at,received_by,verified_at,verified_by
  ) values (
    p_operation,p_plan,p_quantity,'confirmed_service_capacity',v_reference,v_now,v_actor,v_now,v_actor
  );
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id,note)
  values(v_actor,'admin','service_capacity_verified_v2','enterprise_share_receipt',p_operation::text,p_plan::text);

  return p_operation;
end;
$$;

revoke all on function public.admin_confirmable_service_plans_v2(),
  public.admin_verify_service_capacity_v2(uuid,uuid,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_confirmable_service_plans_v2(),
  public.admin_verify_service_capacity_v2(uuid,uuid,integer,text) to authenticated;
