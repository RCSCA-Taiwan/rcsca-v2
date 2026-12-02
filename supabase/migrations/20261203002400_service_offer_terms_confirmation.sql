create table private.enterprise_service_accepted_terms_v2 (
  issuance_id uuid primary key references private.enterprise_service_issuances_v2(id),
  terms_version text not null
);
alter table private.enterprise_service_accepted_terms_v2 enable row level security;
revoke all on private.enterprise_service_accepted_terms_v2 from public,anon,authenticated,service_role;

create function private.service_voucher_terms_version_v2(p_voucher public.enterprise_service_vouchers)
returns text language sql stable security invoker set search_path=''
as $$
  select encode(sha256(convert_to(jsonb_build_array(
    p_voucher.service_kind,p_voucher.booking_conditions,p_voucher.included_services,
    to_char(p_voucher.valid_from,'YYYY-MM-DD'),to_char(p_voucher.valid_until,'YYYY-MM-DD')
  )::text,'UTF8')),'hex')
$$;
revoke all on function private.service_voucher_terms_version_v2(public.enterprise_service_vouchers)
  from public,anon,authenticated,service_role;

create function public.member_enterprise_service_offers_v2()
returns table (
  reward_id uuid,title text,points integer,available_quantity bigint,checkout_enabled boolean,
  service_kind text,booking_conditions text,included_services text,
  valid_from date,valid_until date,terms_version text
)
language sql stable security definer set search_path=''
as $$
  select c.reward_id,c.title,c.points,c.available_quantity,c.checkout_enabled,
    v.service_kind::text,v.booking_conditions,v.included_services,
    v.valid_from,v.valid_until,private.service_voucher_terms_version_v2(v)
  from public.member_enterprise_service_catalog_v2() c
  join lateral (
    select q.id
    from private.enterprise_service_available_vouchers_v2 a
    join public.enterprise_service_vouchers q on q.id=a.voucher_id
    where a.reward_id=c.reward_id
    order by a.expires_on nulls last,q.id limit 1
  ) next_voucher on true
  join public.enterprise_service_vouchers v on v.id=next_voucher.id
  order by c.title,c.reward_id
$$;

create function public.member_issue_enterprise_service_offer_v2(
  p_request uuid,p_reward uuid,p_points integer,p_terms_version text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_issuance uuid;
  v_terms text;
begin
  if p_terms_version is null or p_terms_version !~ '^[0-9a-f]{64}$'
    then raise exception 'service_terms_required'; end if;

  -- A mismatch raises inside the issuance transaction, rolling back wallet and inventory changes.
  v_issuance:=public.member_issue_enterprise_service_preview_v2(p_request,p_reward,p_points);
  select terms_version into v_terms from private.enterprise_service_accepted_terms_v2
    where issuance_id=v_issuance;
  if not found then
    select private.service_voucher_terms_version_v2(v) into strict v_terms
    from public.enterprise_service_assignments_v2 a
    join public.enterprise_service_vouchers v on v.id=a.voucher_id
    where a.issuance_id=v_issuance;
    if v_terms is distinct from p_terms_version then raise exception 'service_terms_changed'; end if;
    insert into private.enterprise_service_accepted_terms_v2(issuance_id,terms_version)
      values(v_issuance,v_terms);
  end if;
  if v_terms is distinct from p_terms_version then raise exception 'service_terms_changed'; end if;
  return v_issuance;
end;
$$;

revoke all on function public.member_issue_enterprise_service_preview_v2(uuid,uuid,integer)
  from public,anon,authenticated,service_role;
revoke all on function public.member_enterprise_service_offers_v2(),
  public.member_issue_enterprise_service_offer_v2(uuid,uuid,integer,text)
  from public,anon,authenticated,service_role;
grant execute on function public.member_enterprise_service_offers_v2(),
  public.member_issue_enterprise_service_offer_v2(uuid,uuid,integer,text) to authenticated;
