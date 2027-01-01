create table private.enterprise_service_bookings_v2 (
  issuance_id uuid primary key references private.enterprise_service_issuances_v2(id),
  request_id uuid not null,
  requested_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','confirmed','declined')),
  updated_at timestamptz not null default clock_timestamp()
);
alter table private.enterprise_service_bookings_v2 enable row level security;
revoke all on private.enterprise_service_bookings_v2 from public,anon,authenticated,service_role;

create function public.member_request_service_booking_v2(p_issuance uuid,p_request uuid,p_requested_at timestamptz)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_voucher record;
  v_previous private.enterprise_service_bookings_v2%rowtype;
  v_day date := (p_requested_at at time zone 'Asia/Taipei')::date;
begin
  if p_request is null or p_requested_at is null then raise exception 'invalid_booking_time'; end if;
  select v.status,v.valid_from,v.valid_until into v_voucher
  from private.enterprise_service_issuances_v2 i
  join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id and a.released_at is null
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  join public.enterprise_share_receipts r on r.id=v.receipt_id
  join public.enterprise_share_plans p on p.id=r.plan_id
  join private.enterprise_service_redemption_preview_v2 g on g.enterprise_id=p.enterprise_id
  join private.enterprise_service_member_preview_v2 m on m.user_id=i.user_id
  where i.id=p_issuance and i.user_id=auth.uid()
  for update of v for share of g,m;
  if not found then raise exception 'service_booking_unavailable'; end if;

  select * into v_previous from private.enterprise_service_bookings_v2 where issuance_id=p_issuance;
  if found and v_previous.request_id=p_request then
    if v_previous.requested_at<>p_requested_at then raise exception 'service_booking_request_mismatch'; end if;
    return;
  end if;
  if v_voucher.status<>'issued' then raise exception 'service_booking_unavailable'; end if;
  if p_requested_at<=statement_timestamp() or not isfinite(p_requested_at)
    or v_day<v_voucher.valid_from or v_day>v_voucher.valid_until
  then raise exception 'invalid_booking_time'; end if;
  if v_previous.status in ('pending','confirmed') then raise exception 'service_booking_already_exists'; end if;

  insert into private.enterprise_service_bookings_v2(issuance_id,request_id,requested_at)
  values(p_issuance,p_request,p_requested_at)
  on conflict (issuance_id) do update set request_id=excluded.request_id,
    requested_at=excluded.requested_at,status='pending',updated_at=clock_timestamp();
end;
$$;

create function public.member_service_bookings_v2()
returns table (issuance_id uuid,requested_at timestamptz,status text)
language sql stable security definer set search_path=''
as $$
  select b.issuance_id,b.requested_at,b.status
  from private.enterprise_service_bookings_v2 b
  join private.enterprise_service_issuances_v2 i on i.id=b.issuance_id
  where i.user_id=auth.uid()
$$;

create view private.partner_service_bookings_v2 with (security_invoker=true) as
select b.issuance_id,b.request_id,b.requested_at,b.status,c.title,v.id as voucher_id,
  v.status::text as voucher_status,p.enterprise_id,v.valid_from,v.valid_until
from private.enterprise_service_bookings_v2 b
join private.enterprise_service_issuances_v2 i on i.id=b.issuance_id
join public.reward_catalog c on c.id=i.reward_id
join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id
join public.enterprise_service_vouchers v on v.id=a.voucher_id
join public.enterprise_share_receipts r on r.id=v.receipt_id
join public.enterprise_share_plans p on p.id=r.plan_id;
revoke all on private.partner_service_bookings_v2 from public,anon,authenticated,service_role;

create function public.partner_service_booking_queue_v2()
returns table (issuance_id uuid,request_id uuid,requested_at timestamptz,status text,title text)
language sql stable security definer set search_path=''
as $$
  select b.issuance_id,b.request_id,b.requested_at,b.status,b.title
  from private.partner_service_bookings_v2 b
  join private.enterprise_service_redemption_preview_v2 g on g.enterprise_id=b.enterprise_id
  join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=b.enterprise_id
  join public.enterprise_users e on e.enterprise_id=s.enterprise_id and e.user_id=s.user_id
  join public.profiles a on a.id=s.user_id and a.is_active
  where s.user_id=auth.uid() and b.voucher_status='issued'
  order by (b.status='pending') desc,b.requested_at,b.issuance_id
  limit 100
$$;

create function public.partner_decide_service_booking_v2(p_issuance uuid,p_request uuid,p_decision text)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_booking private.enterprise_service_bookings_v2%rowtype;
  v_voucher record;
begin
  if p_decision is null or p_decision not in ('confirmed','declined') then raise exception 'invalid_booking_decision'; end if;
  select v.status,v.valid_from,v.valid_until into v_voucher
  from private.partner_service_bookings_v2 b
  join public.enterprise_service_vouchers v on v.id=b.voucher_id
  join private.enterprise_service_redemption_preview_v2 g on g.enterprise_id=b.enterprise_id
  join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=b.enterprise_id
  join public.enterprise_users e on e.enterprise_id=s.enterprise_id and e.user_id=s.user_id
  join public.profiles a on a.id=s.user_id and a.is_active
  where b.issuance_id=p_issuance and s.user_id=auth.uid()
  for update of v for share of g,s,e;
  if not found then raise exception 'service_booking_unavailable'; end if;
  select * into strict v_booking from private.enterprise_service_bookings_v2 where issuance_id=p_issuance;
  if v_booking.request_id is distinct from p_request then raise exception 'service_booking_request_mismatch'; end if;
  if v_booking.status=p_decision then return; end if;
  if v_booking.status<>'pending' or v_voucher.status<>'issued' then raise exception 'service_booking_unavailable'; end if;
  if p_decision='confirmed' and (v_booking.requested_at<=statement_timestamp()
    or (v_booking.requested_at at time zone 'Asia/Taipei')::date<v_voucher.valid_from
    or (v_booking.requested_at at time zone 'Asia/Taipei')::date>v_voucher.valid_until)
  then raise exception 'invalid_booking_time'; end if;

  update private.enterprise_service_bookings_v2 set status=p_decision,updated_at=clock_timestamp()
  where issuance_id=p_issuance;
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(auth.uid(),'enterprise_staff','service_booking_'||p_decision,'enterprise_service_booking',p_request::text);
end;
$$;

revoke all on function public.member_request_service_booking_v2(uuid,uuid,timestamptz),
  public.member_service_bookings_v2(),public.partner_service_booking_queue_v2(),
  public.partner_decide_service_booking_v2(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.member_request_service_booking_v2(uuid,uuid,timestamptz),
  public.member_service_bookings_v2(),public.partner_service_booking_queue_v2(),
  public.partner_decide_service_booking_v2(uuid,uuid,text) to authenticated;
