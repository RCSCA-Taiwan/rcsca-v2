-- Existing preview entries are effective only while the enterprise is approved.
create view private.approved_service_redemption_preview_v2 with (security_invoker=true) as
select g.enterprise_id
from private.enterprise_service_redemption_preview_v2 g
join public.enterprises e on e.id=g.enterprise_id and e.status='approved';
revoke all on private.approved_service_redemption_preview_v2 from public,anon,authenticated,service_role;

create function private.revoke_departed_service_staff_v2()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if tg_op='UPDATE' and new.enterprise_id=old.enterprise_id and new.user_id=old.user_id then
    return null;
  end if;

  if not exists (
    select 1 from public.enterprise_users u
    where u.enterprise_id=old.enterprise_id and u.user_id=old.user_id
  ) then
    delete from private.enterprise_service_redemption_staff_v2
      where enterprise_id=old.enterprise_id and user_id=old.user_id;
    if found then
      insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
      values(auth.uid(),'system','service_staff_membership_ended_v2',
        'enterprise_service_staff',old.enterprise_id::text||'/'||old.user_id::text);
    end if;
  end if;
  return null;
end;
$$;
revoke all on function private.revoke_departed_service_staff_v2() from public,anon,authenticated,service_role;

create trigger revoke_departed_service_staff_v2
after delete or update of enterprise_id,user_id on public.enterprise_users
for each row execute function private.revoke_departed_service_staff_v2();

create or replace function public.partner_service_redemption_preview_v2()
returns boolean language sql stable security definer set search_path=''
as $$
  select exists (
    select 1 from private.approved_service_redemption_preview_v2 p
    join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=p.enterprise_id
    join public.enterprise_users e on e.enterprise_id=p.enterprise_id and e.user_id=s.user_id
    join public.profiles a on a.id=s.user_id and a.is_active
    where s.user_id=auth.uid()
  )
$$;

create or replace function public.partner_redeem_service_preview_v2(p_serial text)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_serial text := btrim(coalesce(p_serial,''));
begin
  if auth.uid() is null or length(v_serial)<>36 then raise exception 'service_voucher_unavailable'; end if;
  perform 1
  from private.approved_service_redemption_preview_v2 g
  join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=g.enterprise_id and s.user_id=auth.uid()
  join public.enterprise_share_plans p on p.enterprise_id=g.enterprise_id
  join public.enterprise_share_receipts r on r.plan_id=p.id
  join public.enterprise_service_vouchers v on v.receipt_id=r.id
  where v.serial_number=v_serial
  for share of g;
  if not found then raise exception 'service_voucher_unavailable'; end if;

  return private.redeem_enterprise_service_serial_v2(v_serial);
end;
$$;

create or replace function public.partner_service_booking_queue_v2()
returns table (issuance_id uuid,request_id uuid,requested_at timestamptz,status text,title text)
language sql stable security definer set search_path=''
as $$
  select b.issuance_id,b.request_id,b.requested_at,b.status,b.title
  from private.partner_service_bookings_v2 b
  join private.approved_service_redemption_preview_v2 g on g.enterprise_id=b.enterprise_id
  join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=b.enterprise_id
  join public.enterprise_users e on e.enterprise_id=s.enterprise_id and e.user_id=s.user_id
  join public.profiles a on a.id=s.user_id and a.is_active
  where s.user_id=auth.uid() and b.voucher_status='issued'
  order by (b.status='pending') desc,b.requested_at,b.issuance_id
  limit 100
$$;

create or replace function public.partner_decide_service_booking_v2(p_issuance uuid,p_request uuid,p_decision text)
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
  join private.approved_service_redemption_preview_v2 g on g.enterprise_id=b.enterprise_id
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

create or replace function public.member_request_service_booking_v2(p_issuance uuid,p_request uuid,p_requested_at timestamptz)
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

create or replace function public.member_enterprise_service_catalog_v2()
returns table (reward_id uuid,title text,points integer,available_quantity bigint,checkout_enabled boolean)
language plpgsql stable security definer set search_path=''
as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null or not exists(select 1 from public.profiles where id=v_user and is_active)
    or (private.member_points_wallet(v_user)->>'status') is distinct from 'active_cycle'
  then raise exception 'active_member_required'; end if;

  return query
  select c.id,c.title,c.point_cost,count(*),
    exists(select 1 from private.enterprise_service_member_preview_v2 m where m.user_id=v_user)
    and exists(select 1 from private.approved_service_redemption_preview_v2 g where g.enterprise_id=c.enterprise_id)
  from private.enterprise_service_available_vouchers_v2 v
  join public.reward_catalog c on c.id=v.reward_id
  group by c.id,c.title,c.point_cost,c.enterprise_id
  order by c.title,c.id;
end;
$$;

create or replace function public.member_issue_enterprise_service_preview_v2(p_request uuid,p_reward uuid,p_points integer)
returns uuid language plpgsql security definer set search_path=''
as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'service_checkout_closed'; end if;
  perform 1 from public.profiles where id=v_user and is_active for no key update;
  if not found then raise exception 'active_member_required'; end if;
  perform 1 from private.enterprise_service_member_preview_v2 where user_id=v_user for share;
  if not found then raise exception 'service_checkout_closed'; end if;
  perform 1 from private.approved_service_redemption_preview_v2 g
    join public.reward_catalog c on c.enterprise_id=g.enterprise_id
    where c.id=p_reward for share of g;
  if not found then raise exception 'service_checkout_closed'; end if;
  return private.issue_enterprise_service_voucher_v2(v_user,p_request,p_reward,p_points);
end;
$$;
