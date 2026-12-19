create table private.enterprise_service_slots_v2 (
  id uuid primary key,
  reward_id uuid not null references public.reward_catalog(id),
  starts_at timestamptz not null,
  capacity integer not null check(capacity>0),
  unique(reward_id,starts_at)
);
alter table private.enterprise_service_slots_v2 enable row level security;
alter table private.enterprise_service_bookings_v2
  add column slot_id uuid references private.enterprise_service_slots_v2(id);
create index enterprise_service_booking_slot_v2 on private.enterprise_service_bookings_v2(slot_id)
  where slot_id is not null;
revoke all on private.enterprise_service_slots_v2 from public,anon,authenticated,service_role;

create view private.partner_service_slot_rewards_v2 with (security_invoker=true) as
select distinct c.id,c.title,c.enterprise_id
from public.reward_catalog c
join public.enterprise_service_catalog_v2 m on m.reward_id=c.id
join private.approved_service_redemption_preview_v2 g on g.enterprise_id=c.enterprise_id
where c.status='draft' and c.fulfillment_type='service';
revoke all on private.partner_service_slot_rewards_v2 from public,anon,authenticated,service_role;

create function public.partner_service_slots_v2()
returns table (reward_id uuid,title text,slot_id uuid,starts_at timestamptz,capacity integer)
language sql stable security definer set search_path=''
as $$
  select r.id,r.title,t.id,t.starts_at,t.capacity
  from private.partner_service_slot_rewards_v2 r
  left join private.enterprise_service_slots_v2 t on t.reward_id=r.id and t.starts_at>now()
  where exists (
    select 1 from private.enterprise_service_redemption_staff_v2 s
    join public.enterprise_users e on e.enterprise_id=s.enterprise_id and e.user_id=s.user_id
    join public.profiles p on p.id=s.user_id and p.is_active
    where s.enterprise_id=r.enterprise_id and s.user_id=auth.uid()
  )
  order by r.title,r.id,t.starts_at,t.id
  limit 100
$$;

create function public.partner_create_service_slot_v2(p_slot uuid,p_reward uuid,p_start timestamptz,p_capacity integer)
returns uuid language plpgsql security definer set search_path=''
as $$
declare v_enterprise uuid;
begin
  if p_slot is null or p_start is null or not isfinite(p_start) or p_capacity is null or p_capacity<1
  then raise exception 'invalid_service_slot'; end if;
  select c.enterprise_id into v_enterprise
  from public.reward_catalog c
  join private.approved_service_redemption_preview_v2 g on g.enterprise_id=c.enterprise_id
  join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=c.enterprise_id and s.user_id=auth.uid()
  join public.enterprise_users e on e.enterprise_id=s.enterprise_id and e.user_id=s.user_id
  join public.profiles p on p.id=s.user_id and p.is_active
  where c.id=p_reward and exists(select 1 from private.partner_service_slot_rewards_v2 r where r.id=c.id)
  for share of g,s,e;
  if not found then raise exception 'service_slot_unavailable'; end if;

  if p_start<=statement_timestamp() then raise exception 'invalid_service_slot'; end if;
  insert into private.enterprise_service_slots_v2(id,reward_id,starts_at,capacity)
    values(p_slot,p_reward,p_start,p_capacity) on conflict do nothing;
  if not exists(select 1 from private.enterprise_service_slots_v2
     where id=p_slot and reward_id=p_reward and starts_at=p_start and capacity=p_capacity)
  then raise exception 'service_slot_conflict'; end if;
  return p_slot;
end;
$$;

create view private.member_service_slot_vouchers_v2 with (security_invoker=true) as
select i.id as issuance_id,i.user_id,i.reward_id,v.id as voucher_id,v.valid_from,v.valid_until,c.enterprise_id
from private.enterprise_service_issuances_v2 i
join public.reward_catalog c on c.id=i.reward_id
join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id and a.released_at is null
join public.enterprise_service_vouchers v on v.id=a.voucher_id and v.status='issued'
join private.enterprise_service_member_preview_v2 m on m.user_id=i.user_id
join private.approved_service_redemption_preview_v2 g on g.enterprise_id=c.enterprise_id;
revoke all on private.member_service_slot_vouchers_v2 from public,anon,authenticated,service_role;

create function private.service_slot_used_v2(p_slot uuid)
returns bigint language sql stable security invoker set search_path=''
as $$
  select count(*) from private.enterprise_service_bookings_v2 b
  join public.enterprise_service_assignments_v2 a on a.issuance_id=b.issuance_id and a.released_at is null
  join public.enterprise_service_vouchers v on v.id=a.voucher_id and v.status in ('issued','redeemed')
  where b.slot_id=p_slot
$$;
revoke all on function private.service_slot_used_v2(uuid) from public,anon,authenticated,service_role;

create function public.member_service_slots_v2(p_issuance uuid)
returns table (slot_id uuid,starts_at timestamptz,remaining bigint)
language sql stable security definer set search_path=''
as $$
  select t.id,t.starts_at,greatest(t.capacity-private.service_slot_used_v2(t.id),0)
  from private.member_service_slot_vouchers_v2 v
  join private.enterprise_service_slots_v2 t on t.reward_id=v.reward_id
  where v.issuance_id=p_issuance and v.user_id=auth.uid() and t.starts_at>now()
    and (v.valid_from is null or (t.starts_at at time zone 'Asia/Taipei')::date>=v.valid_from)
    and (v.valid_until is null or (t.starts_at at time zone 'Asia/Taipei')::date<=v.valid_until)
  order by t.starts_at,t.id limit 50
$$;

create function public.member_book_service_slot_v2(p_issuance uuid,p_slot uuid,p_request uuid)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_voucher record;
  v_previous private.enterprise_service_bookings_v2%rowtype;
  v_slot private.enterprise_service_slots_v2%rowtype;
  v_day date;
begin
  if p_slot is null or p_request is null then raise exception 'invalid_service_slot'; end if;
  select gate.* into v_voucher
  from private.member_service_slot_vouchers_v2 gate
  join public.enterprise_service_vouchers v on v.id=gate.voucher_id
  join private.approved_service_redemption_preview_v2 g on g.enterprise_id=gate.enterprise_id
  join private.enterprise_service_member_preview_v2 m on m.user_id=gate.user_id
  where gate.issuance_id=p_issuance and gate.user_id=auth.uid() and v.status='issued'
  for update of v for share of g,m;
  if not found then raise exception 'service_booking_unavailable'; end if;

  select * into v_previous from private.enterprise_service_bookings_v2 where issuance_id=p_issuance;
  if found and v_previous.request_id=p_request then
    if v_previous.slot_id is distinct from p_slot then raise exception 'service_booking_request_mismatch'; end if;
    return;
  end if;
  if v_previous.status in ('pending','confirmed') or exists(
    select 1 from private.enterprise_service_booking_history_v2 where issuance_id=p_issuance and request_id=p_request
  ) then raise exception 'service_booking_already_exists'; end if;

  -- A locked slot serializes competing bookings. Count seats after acquiring the row lock.
  select * into v_slot from private.enterprise_service_slots_v2
    where id=p_slot and reward_id=v_voucher.reward_id for update;
  if not found or v_slot.starts_at<=clock_timestamp() then raise exception 'service_slot_unavailable'; end if;
  v_day:=(v_slot.starts_at at time zone 'Asia/Taipei')::date;
  if v_day<v_voucher.valid_from or v_day>v_voucher.valid_until then raise exception 'service_slot_unavailable'; end if;
  if private.service_slot_used_v2(p_slot)>=v_slot.capacity then raise exception 'service_slot_full'; end if;
  if v_previous.request_id is not null then
    insert into private.enterprise_service_booking_history_v2(issuance_id,request_id,requested_at,status,updated_at)
      values(p_issuance,v_previous.request_id,v_previous.requested_at,v_previous.status,v_previous.updated_at);
  end if;
  insert into private.enterprise_service_bookings_v2(issuance_id,request_id,requested_at,status,slot_id)
    values(p_issuance,p_request,v_slot.starts_at,'confirmed',p_slot)
  on conflict(issuance_id) do update set request_id=excluded.request_id,requested_at=excluded.requested_at,
    status='confirmed',slot_id=excluded.slot_id,updated_at=clock_timestamp();
end;
$$;
revoke all on function public.partner_service_slots_v2(),
  public.partner_create_service_slot_v2(uuid,uuid,timestamptz,integer),
  public.member_service_slots_v2(uuid),public.member_book_service_slot_v2(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.partner_service_slots_v2(),
  public.partner_create_service_slot_v2(uuid,uuid,timestamptz,integer),
  public.member_service_slots_v2(uuid),public.member_book_service_slot_v2(uuid,uuid,uuid) to authenticated;
