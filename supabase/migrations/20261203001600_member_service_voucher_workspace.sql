create table private.enterprise_service_member_preview_v2 (
  user_id uuid primary key references public.profiles(id) on delete cascade
);
alter table private.enterprise_service_member_preview_v2 enable row level security;
revoke all on private.enterprise_service_member_preview_v2 from public,anon,authenticated,service_role;

create function public.member_enterprise_service_catalog_v2()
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
    and exists(select 1 from private.enterprise_service_redemption_preview_v2 g where g.enterprise_id=c.enterprise_id)
  from private.enterprise_service_available_vouchers_v2 v
  join public.reward_catalog c on c.id=v.reward_id
  group by c.id,c.title,c.point_cost,c.enterprise_id
  order by c.title,c.id;
end;
$$;

create function public.member_issue_enterprise_service_preview_v2(p_request uuid,p_reward uuid,p_points integer)
returns uuid language plpgsql security definer set search_path=''
as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'service_checkout_closed'; end if;
  perform 1 from public.profiles where id=v_user and is_active for no key update;
  if not found then raise exception 'active_member_required'; end if;
  perform 1 from private.enterprise_service_member_preview_v2 where user_id=v_user for share;
  if not found then raise exception 'service_checkout_closed'; end if;
  perform 1 from private.enterprise_service_redemption_preview_v2 g
    join public.reward_catalog c on c.enterprise_id=g.enterprise_id
    where c.id=p_reward for share of g;
  if not found then raise exception 'service_checkout_closed'; end if;
  return private.issue_enterprise_service_voucher_v2(v_user,p_request,p_reward,p_points);
end;
$$;

create function public.member_enterprise_service_vouchers_v2()
returns table (issuance_id uuid,title text,points integer,status text,valid_until date,
  serial_number text,booking_conditions text,included_services text)
language plpgsql stable security definer set search_path=''
as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'login_required'; end if;
  return query
  select i.id,c.title,i.points,
    case when v.status='issued' and v.valid_until<(now() at time zone 'Asia/Taipei')::date
         then 'expired' else v.status::text end,
    v.valid_until,
    case when v.status='issued'
      and (v.valid_until is null or v.valid_until>=(now() at time zone 'Asia/Taipei')::date)
      and (v.valid_from is null or v.valid_from<=(now() at time zone 'Asia/Taipei')::date)
      then v.serial_number end,
    v.booking_conditions,v.included_services
  from private.enterprise_service_issuances_v2 i
  join public.reward_catalog c on c.id=i.reward_id
  join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  where i.user_id=v_user
  order by a.assigned_at desc,i.id
  limit 50;
end;
$$;

revoke all on function public.member_enterprise_service_catalog_v2(),
  public.member_issue_enterprise_service_preview_v2(uuid,uuid,integer),
  public.member_enterprise_service_vouchers_v2() from public,anon,authenticated,service_role;
grant execute on function public.member_enterprise_service_catalog_v2(),
  public.member_issue_enterprise_service_preview_v2(uuid,uuid,integer),
  public.member_enterprise_service_vouchers_v2() to authenticated;
