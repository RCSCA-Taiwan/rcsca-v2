create or replace function public.member_withdraw_service_booking_v2(p_issuance uuid,p_request uuid)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_user uuid := auth.uid();
  v_booking private.enterprise_service_bookings_v2%rowtype;
  v_slot_start timestamptz;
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
  if v_booking.status='confirmed' and v_booking.slot_id is not null then
    -- Match fixed booking and rescheduling: voucher first, then the slot.
    select starts_at into v_slot_start from private.enterprise_service_slots_v2
    where id=v_booking.slot_id for update;
    if not found or v_slot_start<=clock_timestamp() or not exists (
      select 1 from public.enterprise_service_assignments_v2 a
      join public.enterprise_service_vouchers v on v.id=a.voucher_id
      where a.issuance_id=p_issuance and a.released_at is null and v.status='issued'
    ) then raise exception 'service_slot_unavailable'; end if;

    insert into private.enterprise_service_booking_history_v2
      (issuance_id,request_id,requested_at,status,updated_at,slot_id)
    values(p_issuance,p_request,v_booking.requested_at,'withdrawn',clock_timestamp(),v_booking.slot_id);
    delete from private.enterprise_service_bookings_v2 where issuance_id=p_issuance;
  else
    if v_booking.status<>'pending' then raise exception 'service_booking_not_pending'; end if;
    update private.enterprise_service_bookings_v2
    set status='withdrawn',updated_at=clock_timestamp() where issuance_id=p_issuance;
  end if;
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_user,'member','service_booking_withdrawn','enterprise_service_booking',p_request::text);
end;
$$;
