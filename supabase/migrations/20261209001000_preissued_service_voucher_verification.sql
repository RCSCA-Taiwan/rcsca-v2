create table private.enterprise_preissued_service_credentials_v2 (
  receipt_id uuid primary key references public.enterprise_share_receipts(id),
  enterprise_id uuid not null references public.enterprises(id),
  provider_code text not null check (length(provider_code) between 1 and 512),
  expires_on date not null,
  verification_reference text not null check (length(verification_reference) between 1 and 2000),
  unique(enterprise_id,provider_code)
);
alter table private.enterprise_preissued_service_credentials_v2 enable row level security;
revoke all on private.enterprise_preissued_service_credentials_v2 from public,anon,authenticated,service_role;

create function public.admin_verify_preissued_service_voucher_v2(
  p_plan uuid,p_operation uuid,p_provider_code text,p_expires_on date,p_reference text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_now timestamptz := statement_timestamp();
  v_today date := (v_now at time zone 'Asia/Taipei')::date;
  v_code text := btrim(coalesce(p_provider_code,''));
  v_reference text := btrim(coalesce(p_reference,''));
  v_enterprise uuid;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_plan is null or p_operation is null or p_expires_on is null or not isfinite(p_expires_on)
     or length(v_code) not between 1 and 512 or v_code ~ '[[:cntrl:]]'
     or length(v_reference) not between 1 and 2000
  then raise exception 'invalid_preissued_service_verification'; end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('service-capacity-verification:'||p_operation::text,0)
  );
  if exists (select 1 from public.enterprise_share_receipts where id=p_operation) then
    if exists (
      select 1 from public.enterprise_share_receipts r
      join private.enterprise_preissued_service_credentials_v2 c on c.receipt_id=r.id
      where r.id=p_operation and r.plan_id=p_plan and r.kind='preissued_voucher' and r.verified_by=v_actor
        and c.provider_code=v_code and c.expires_on=p_expires_on and c.verification_reference=v_reference
    ) then return p_operation; end if;
    raise exception 'service_verification_request_mismatch';
  end if;

  select p.enterprise_id into v_enterprise from public.enterprise_share_plans p
  where p.id=p_plan and p.resource_type='service' and p.status in ('accepted','completed')
    and p.approved_points is not null and (p.valid_until is null or p.valid_until>=v_today)
    and (p.valid_from is null or p.valid_from<=p_expires_on)
  for share;
  if not found then raise exception 'service_plan_not_eligible'; end if;
  if p_expires_on<v_today then raise exception 'preissued_service_voucher_expired'; end if;

  insert into public.enterprise_share_receipts(
    id,plan_id,quantity,kind,received_at,received_by,verified_at,verified_by
  ) values (p_operation,p_plan,1,'preissued_voucher',v_now,v_actor,v_now,v_actor);

  insert into private.enterprise_preissued_service_credentials_v2(
    receipt_id,enterprise_id,provider_code,expires_on,verification_reference
  ) values (p_operation,v_enterprise,v_code,p_expires_on,v_reference)
  on conflict (enterprise_id,provider_code) do nothing;
  if not found then raise exception 'preissued_service_voucher_duplicate'; end if;

  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id,note)
  values(v_actor,'admin','preissued_service_voucher_verified_v2','enterprise_share_receipt',p_operation::text,p_plan::text);
  return p_operation;
end;
$$;

revoke all on function public.admin_verify_preissued_service_voucher_v2(uuid,uuid,text,date,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_verify_preissued_service_voucher_v2(uuid,uuid,text,date,text)
  to authenticated;
