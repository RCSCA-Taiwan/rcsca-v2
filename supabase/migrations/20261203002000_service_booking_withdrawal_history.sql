alter table private.enterprise_service_bookings_v2
  drop constraint enterprise_service_bookings_v2_status_check,
  add constraint enterprise_service_bookings_v2_status_check
    check (status in ('pending','confirmed','declined','withdrawn'));

create table private.enterprise_service_booking_history_v2 (
  issuance_id uuid not null references private.enterprise_service_issuances_v2(id),
  request_id uuid not null,
  requested_at timestamptz not null,
  status text not null check (status in ('declined','withdrawn')),
  updated_at timestamptz not null,
  primary key (issuance_id,request_id)
);
alter table private.enterprise_service_booking_history_v2 enable row level security;
revoke all on private.enterprise_service_booking_history_v2 from public,anon,authenticated,service_role;

create or replace function public.member_request_service_booking_v2(p_issuance uuid,p_request uuid,p_requested_at timestamptz)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_voucher record;
  v_previous private.enterprise_service_bookings_v2%rowtype;
  v_archived_at timestamptz;
  v_day date := (p_requested_at at time zone 'Asia/Taipei')::date;
begin
  if p_request is null or p_requested_at is null then raise exception 'invalid_booking_time'; end if;
  select v.status,v.valid_from,v.valid_until into v_voucher
  from private.enterprise_service_issuances_v2 i
  join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id and a.released_at is null
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  join public.enterprise_share_receipts r on r.id=v.receipt_id
  join public.enterprise_share_plans p on p.id=r.plan_id
  join private.approved_service_redemption_preview_v2 g on g.enterprise_id=p.enterprise_id
  join private.enterprise_service_member_preview_v2 m on m.user_id=i.user_id
  where i.id=p_issuance and i.user_id=auth.uid()
  for update of v for share of g,m;
  if not found then raise exception 'service_booking_unavailable'; end if;

  select * into v_previous from private.enterprise_service_bookings_v2 where issuance_id=p_issuance;
  if found and v_previous.request_id=p_request then
    if v_previous.requested_at<>p_requested_at then raise exception 'service_booking_request_mismatch'; end if;
    return;
  end if;
  select requested_at into v_archived_at
  from private.enterprise_service_booking_history_v2
  where issuance_id=p_issuance and request_id=p_request;
  if found then
    if v_archived_at<>p_requested_at then raise exception 'service_booking_request_mismatch'; end if;
    return;
  end if;
  if v_voucher.status<>'issued' then raise exception 'service_booking_unavailable'; end if;
  if p_requested_at<=statement_timestamp() or not isfinite(p_requested_at)
    or v_day<v_voucher.valid_from or v_day>v_voucher.valid_until
  then raise exception 'invalid_booking_time'; end if;
  if v_previous.status in ('pending','confirmed') then raise exception 'service_booking_already_exists'; end if;

  if v_previous.request_id is not null then
    insert into private.enterprise_service_booking_history_v2
      (issuance_id,request_id,requested_at,status,updated_at)
    values(p_issuance,v_previous.request_id,v_previous.requested_at,v_previous.status,v_previous.updated_at);
  end if;

  insert into private.enterprise_service_bookings_v2(issuance_id,request_id,requested_at)
  values(p_issuance,p_request,p_requested_at)
  on conflict (issuance_id) do update set request_id=excluded.request_id,
    requested_at=excluded.requested_at,status='pending',updated_at=clock_timestamp();
end;
$$;

create function public.member_withdraw_service_booking_v2(p_issuance uuid,p_request uuid)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_user uuid := auth.uid();
  v_booking private.enterprise_service_bookings_v2%rowtype;
begin
  if v_user is null then raise exception 'login_required'; end if;
  perform 1
  from private.enterprise_service_issuances_v2 i
  join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  where i.id=p_issuance and i.user_id=v_user for update of v;
  if not found then raise exception 'service_booking_unavailable'; end if;

  select * into v_booking from private.enterprise_service_bookings_v2 where issuance_id=p_issuance;
  if not found or v_booking.request_id is distinct from p_request then
    if exists (
      select 1 from private.enterprise_service_booking_history_v2
      where issuance_id=p_issuance and request_id=p_request and status='withdrawn'
    ) then return; end if;
    raise exception 'service_booking_request_mismatch';
  end if;
  if v_booking.status='withdrawn' then return; end if;
  if v_booking.status<>'pending' then raise exception 'service_booking_not_pending'; end if;

  update private.enterprise_service_bookings_v2
  set status='withdrawn',updated_at=clock_timestamp() where issuance_id=p_issuance;
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_user,'member','service_booking_withdrawn','enterprise_service_booking',p_request::text);
end;
$$;

create function public.member_service_booking_details_v2()
returns table (issuance_id uuid,request_id uuid,requested_at timestamptz,status text,is_current boolean)
language sql stable security definer set search_path=''
as $$
  select b.issuance_id,b.request_id,b.requested_at,b.status,true
  from private.enterprise_service_bookings_v2 b
  join private.enterprise_service_issuances_v2 i on i.id=b.issuance_id
  where i.user_id=auth.uid()
  union all
  select h.issuance_id,h.request_id,h.requested_at,h.status,false
  from private.enterprise_service_booking_history_v2 h
  join private.enterprise_service_issuances_v2 i on i.id=h.issuance_id
  where i.user_id=auth.uid()
  order by 5 desc,3 desc,2
$$;
revoke all on function public.member_withdraw_service_booking_v2(uuid,uuid),
  public.member_service_booking_details_v2() from public,anon,authenticated,service_role;
grant execute on function public.member_withdraw_service_booking_v2(uuid,uuid),
  public.member_service_booking_details_v2() to authenticated;
