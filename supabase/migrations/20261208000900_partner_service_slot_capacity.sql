create table private.enterprise_service_slot_capacity_changes_v2 (
  slot_id uuid not null references private.enterprise_service_slots_v2(id),
  operation_id uuid not null,
  actor_id uuid not null references auth.users(id),
  previous_capacity integer not null,
  new_capacity integer not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (slot_id,operation_id)
);
alter table private.enterprise_service_slot_capacity_changes_v2 enable row level security;
revoke all on private.enterprise_service_slot_capacity_changes_v2 from public,anon,authenticated,service_role;

create function public.partner_update_service_slot_capacity_v2(
  p_slot uuid,p_operation uuid,p_expected integer,p_capacity integer
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_slot private.enterprise_service_slots_v2%rowtype;
  v_previous private.enterprise_service_slot_capacity_changes_v2%rowtype;
begin
  if p_operation is null or p_expected is null or p_expected<1 or p_capacity is null
    or p_capacity<1 or p_capacity=p_expected then raise exception 'invalid_service_slot_capacity'; end if;

  select t.* into v_slot
  from private.enterprise_service_slots_v2 t
  join private.partner_service_slot_rewards_v2 r on r.id=t.reward_id
  join private.approved_service_redemption_preview_v2 g on g.enterprise_id=r.enterprise_id
  join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=r.enterprise_id and s.user_id=auth.uid()
  join public.enterprise_users e on e.enterprise_id=s.enterprise_id and e.user_id=s.user_id
  join public.profiles p on p.id=s.user_id and p.is_active
  where t.id=p_slot
  for update of t for share of g,s,e;
  if not found then raise exception 'service_slot_unavailable'; end if;

  select * into v_previous from private.enterprise_service_slot_capacity_changes_v2
  where slot_id=p_slot and operation_id=p_operation;
  if found then
    if (v_previous.actor_id,v_previous.previous_capacity,v_previous.new_capacity)
      is distinct from (auth.uid(),p_expected,p_capacity) then raise exception 'service_slot_capacity_mismatch'; end if;
    return;
  end if;
  if v_slot.starts_at<=clock_timestamp() then raise exception 'service_slot_unavailable'; end if;
  if v_slot.capacity<>p_expected then raise exception 'service_slot_capacity_changed'; end if;
  if private.service_slot_used_v2(p_slot)>p_capacity then raise exception 'service_slot_capacity_below_bookings'; end if;

  insert into private.enterprise_service_slot_capacity_changes_v2
    (slot_id,operation_id,actor_id,previous_capacity,new_capacity)
  values(p_slot,p_operation,auth.uid(),v_slot.capacity,p_capacity);
  update private.enterprise_service_slots_v2 set capacity=p_capacity where id=p_slot;
end;
$$;

create function public.partner_service_slot_workload_v2()
returns table (reward_id uuid,title text,slot_id uuid,starts_at timestamptz,capacity integer,booked bigint)
language sql stable security definer set search_path=''
as $$
  select s.reward_id,s.title,s.slot_id,s.starts_at,s.capacity,private.service_slot_used_v2(s.slot_id)
  from public.partner_service_slots_v2() s
  order by s.title,s.reward_id,s.starts_at,s.slot_id;
$$;
revoke all on function public.partner_update_service_slot_capacity_v2(uuid,uuid,integer,integer),
  public.partner_service_slot_workload_v2() from public,anon,authenticated,service_role;
grant execute on function public.partner_update_service_slot_capacity_v2(uuid,uuid,integer,integer),
  public.partner_service_slot_workload_v2() to authenticated;

create or replace function public.partner_create_service_slot_v2(p_slot uuid,p_reward uuid,p_start timestamptz,p_capacity integer)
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
  if not exists(select 1 from private.enterprise_service_slots_v2 t
     where t.id=p_slot and t.reward_id=p_reward and t.starts_at=p_start
       and coalesce((select c.previous_capacity from private.enterprise_service_slot_capacity_changes_v2 c
         where c.slot_id=t.id order by c.created_at,c.operation_id limit 1),t.capacity)=p_capacity)
  then raise exception 'service_slot_conflict'; end if;
  return p_slot;
end;
$$;

