alter table private.enterprise_service_booking_history_v2
  add column slot_id uuid references private.enterprise_service_slots_v2(id),
  drop constraint enterprise_service_booking_history_v2_status_check,
  add constraint enterprise_service_booking_history_v2_status_check
    check (status in ('declined','withdrawn','rescheduled'));

create function public.member_reschedule_service_slot_v2(
  p_issuance uuid,p_previous_request uuid,p_slot uuid,p_request uuid
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_voucher record;
  v_current private.enterprise_service_bookings_v2%rowtype;
  v_slot private.enterprise_service_slots_v2%rowtype;
  v_old_start timestamptz;
  v_day date;
begin
  if p_slot is null or p_request is null or p_previous_request is null or p_previous_request=p_request
  then raise exception 'invalid_service_slot'; end if;
  select gate.* into v_voucher
  from private.member_service_slot_vouchers_v2 gate
  join public.enterprise_service_vouchers v on v.id=gate.voucher_id
  join private.approved_service_redemption_preview_v2 g on g.enterprise_id=gate.enterprise_id
  join private.enterprise_service_member_preview_v2 m on m.user_id=gate.user_id
  where gate.issuance_id=p_issuance and gate.user_id=auth.uid() and v.status='issued'
  for update of v for share of g,m;
  if not found then raise exception 'service_booking_unavailable'; end if;

  select * into v_current from private.enterprise_service_bookings_v2 where issuance_id=p_issuance;
  if not found or v_current.status<>'confirmed' or v_current.slot_id is null
    then raise exception 'service_booking_unavailable'; end if;
  if v_current.request_id=p_request then
    if v_current.slot_id<>p_slot then raise exception 'service_booking_request_mismatch'; end if;
    return;
  end if;
  if exists(select 1 from private.enterprise_service_booking_history_v2 h
    where h.issuance_id=p_issuance and h.request_id=p_request) then
    if not exists(select 1 from private.enterprise_service_booking_history_v2 h
      where h.issuance_id=p_issuance and h.request_id=p_request and h.slot_id=p_slot)
    then raise exception 'service_booking_request_mismatch'; end if;
    return;
  end if;
  if v_current.request_id<>p_previous_request or v_current.slot_id=p_slot
    then raise exception 'service_booking_request_mismatch'; end if;

  -- A deterministic order prevents opposite-direction moves from locking each other out.
  perform 1 from private.enterprise_service_slots_v2
    where id in (v_current.slot_id,p_slot) order by id for update;
  select starts_at into strict v_old_start from private.enterprise_service_slots_v2 where id=v_current.slot_id;
  select * into v_slot from private.enterprise_service_slots_v2 where id=p_slot and reward_id=v_voucher.reward_id;
  if not found or v_old_start<=clock_timestamp() or v_slot.starts_at<=clock_timestamp()
    then raise exception 'service_slot_unavailable'; end if;
  v_day:=(v_slot.starts_at at time zone 'Asia/Taipei')::date;
  if v_day<v_voucher.valid_from or v_day>v_voucher.valid_until
    then raise exception 'service_slot_unavailable'; end if;
  if private.service_slot_used_v2(p_slot)>=v_slot.capacity then raise exception 'service_slot_full'; end if;

  insert into private.enterprise_service_booking_history_v2(issuance_id,request_id,requested_at,status,updated_at,slot_id)
    values(p_issuance,v_current.request_id,v_current.requested_at,'rescheduled',clock_timestamp(),v_current.slot_id);
  update private.enterprise_service_bookings_v2
    set slot_id=p_slot,requested_at=v_slot.starts_at,request_id=p_request,updated_at=clock_timestamp()
    where issuance_id=p_issuance;
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
    values(auth.uid(),'member','service_slot_rescheduled','enterprise_service_booking',p_request::text);
end;
$$;

create function public.member_service_booking_schedule_v2()
returns table (issuance_id uuid,request_id uuid,requested_at timestamptz,status text,is_current boolean,slot_id uuid)
language sql stable security definer set search_path=''
as $$
  select b.issuance_id,b.request_id,b.requested_at,b.status,true,b.slot_id
  from private.enterprise_service_bookings_v2 b
  join private.enterprise_service_issuances_v2 i on i.id=b.issuance_id
  where i.user_id=auth.uid()
  union all
  select h.issuance_id,h.request_id,h.requested_at,h.status,false,h.slot_id
  from private.enterprise_service_booking_history_v2 h
  join private.enterprise_service_issuances_v2 i on i.id=h.issuance_id
  where i.user_id=auth.uid()
  order by 5 desc,3 desc,2
$$;
revoke all on function public.member_reschedule_service_slot_v2(uuid,uuid,uuid,uuid),
  public.member_service_booking_schedule_v2() from public,anon,authenticated,service_role;
grant execute on function public.member_reschedule_service_slot_v2(uuid,uuid,uuid,uuid),
  public.member_service_booking_schedule_v2() to authenticated;
