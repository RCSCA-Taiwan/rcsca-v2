create table private.enterprise_service_provider_refund_checks_v2 (
  issuance_id uuid primary key references private.enterprise_service_issuances_v2(id),
  verified_by uuid not null references public.profiles(id),
  verified_at timestamptz not null default clock_timestamp(),
  reference_note text not null check (length(reference_note) between 1 and 2000)
);
alter table private.enterprise_service_provider_refund_checks_v2 enable row level security;
revoke all on private.enterprise_service_provider_refund_checks_v2 from public,anon,authenticated,service_role;

create or replace function private.guard_revealed_service_credential_v2()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if old.status='issued' and new.status='cancelled' and exists (
    select 1 from private.enterprise_preissued_service_credentials_v2
    where receipt_id=old.receipt_id and first_revealed_at is not null
  ) and not exists (
    select 1 from public.enterprise_service_assignments_v2 a
    join private.enterprise_service_provider_refund_checks_v2 c on c.issuance_id=a.issuance_id
    where a.voucher_id=old.id and a.released_at is null
  ) then raise exception 'preissued_service_credential_already_revealed'; end if;
  return new;
end;
$$;

create function public.admin_refund_verified_preissued_service_v2(
  p_issuance uuid,p_reference text,p_confirmed_unused_and_voided boolean
)
returns table (issuance_id uuid, refunded_points integer, points_expires_at timestamptz, cancelled_at timestamptz)
language plpgsql volatile security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_reference text := btrim(coalesce(p_reference,''));
  v_user uuid;
  v_check private.enterprise_service_provider_refund_checks_v2%rowtype;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_confirmed_unused_and_voided is distinct from true or length(v_reference) not between 1 and 2000
  then raise exception 'service_provider_refund_evidence_required'; end if;

  select i.user_id into v_user from private.enterprise_service_issuances_v2 i where i.id=p_issuance;
  if not found then raise exception 'service_issuance_unavailable'; end if;
  perform 1 from public.profiles where id=v_user for no key update;
  perform 1 from private.enterprise_service_issuances_v2 i where i.id=p_issuance for update;
  select c.* into v_check from private.enterprise_service_provider_refund_checks_v2 c where c.issuance_id=p_issuance;
  if found then
    if v_check.verified_by<>v_actor or v_check.reference_note<>v_reference
    then raise exception 'service_provider_refund_evidence_mismatch'; end if;
    return query select * from public.admin_cancel_service_issuance_receipt_v2(p_issuance);
    return;
  end if;

  perform 1 from public.enterprise_service_assignments_v2 a
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  join private.enterprise_preissued_service_credentials_v2 c on c.receipt_id=v.receipt_id
  where a.issuance_id=p_issuance and a.released_at is null and v.status='issued'
    and c.first_revealed_at is not null
  for update of v;
  if not found then raise exception 'service_provider_refund_unavailable'; end if;

  insert into private.enterprise_service_provider_refund_checks_v2(issuance_id,verified_by,reference_note)
  values(p_issuance,v_actor,v_reference);
  return query select * from public.admin_cancel_service_issuance_receipt_v2(p_issuance);
end;
$$;

create function public.admin_enterprise_service_issuance_details_v3()
returns table (
  issuance_id uuid,title text,points integer,status text,valid_until date,
  refunded_points integer,points_expires_at timestamptz,cancelled_at timestamptz,
  provider_check_required boolean,provider_reference text,provider_verified_at timestamptz
)
language sql stable security definer set search_path=''
as $$
  select d.issuance_id,d.title,d.points,d.status,d.valid_until,d.refunded_points,d.points_expires_at,d.cancelled_at,
    coalesce(d.status='issued' and c.first_revealed_at is not null,false),
    r.reference_note,r.verified_at
  from public.admin_enterprise_service_issuance_details_v2() with ordinality d
  join public.enterprise_service_assignments_v2 a on a.issuance_id=d.issuance_id
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  left join private.enterprise_preissued_service_credentials_v2 c on c.receipt_id=v.receipt_id
  left join private.enterprise_service_provider_refund_checks_v2 r on r.issuance_id=d.issuance_id
  order by d.ordinality;
$$;

revoke all on function public.admin_refund_verified_preissued_service_v2(uuid,text,boolean),
  public.admin_enterprise_service_issuance_details_v3() from public,anon,authenticated,service_role;
grant execute on function public.admin_refund_verified_preissued_service_v2(uuid,text,boolean),
  public.admin_enterprise_service_issuance_details_v3() to authenticated;
