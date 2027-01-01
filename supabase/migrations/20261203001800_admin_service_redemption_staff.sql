create function public.admin_service_redemption_staff_v2(p_tax_id text)
returns table (
  enterprise_id uuid,enterprise_name text,user_id uuid,member_name text,
  role text,eligible boolean,authorized boolean
)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;

  return query
  select e.id,coalesce(e.display_name,e.legal_name),p.id,p.display_name,
    member.role::text,coalesce(p.is_active and e.status='approved' and member.role is not null,false),
    s.user_id is not null
  from public.enterprises e
  left join lateral (
    select u.user_id from public.enterprise_users u where u.enterprise_id=e.id
    union
    select x.user_id from private.enterprise_service_redemption_staff_v2 x where x.enterprise_id=e.id
  ) people on true
  left join public.profiles p on p.id=people.user_id
  left join lateral (
    select u.role from public.enterprise_users u
    where u.enterprise_id=e.id and u.user_id=p.id order by u.role limit 1
  ) member on true
  left join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=e.id and s.user_id=p.id
  where e.tax_id=btrim(p_tax_id)
  order by (s.user_id is not null) desc,p.display_name nulls last,p.id;
end;
$$;

create function public.admin_set_service_redemption_staff_v2(
  p_enterprise uuid,p_user uuid,p_authorized boolean
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_status text;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_enterprise is null or p_user is null or p_authorized is null
    then raise exception 'invalid_service_staff_request'; end if;

  select status::text into v_status from public.enterprises where id=p_enterprise for no key update;
  if not found then raise exception 'service_enterprise_unavailable'; end if;
  if p_authorized then
    if v_status<>'approved' then raise exception 'service_staff_ineligible'; end if;
    perform 1 from public.enterprise_users e
      join public.profiles p on p.id=e.user_id and p.is_active
      where e.enterprise_id=p_enterprise and e.user_id=p_user for share of e;
    if not found then raise exception 'service_staff_ineligible'; end if;

    insert into private.enterprise_service_redemption_staff_v2(enterprise_id,user_id)
      values(p_enterprise,p_user) on conflict do nothing;
  else
    delete from private.enterprise_service_redemption_staff_v2
      where enterprise_id=p_enterprise and user_id=p_user;
  end if;
  if not found then return; end if;

  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'admin',
    case when p_authorized then 'service_staff_authorized_v2' else 'service_staff_revoked_v2' end,
    'enterprise_service_staff',p_enterprise::text||'/'||p_user::text);
end;
$$;

revoke all on function public.admin_service_redemption_staff_v2(text),
  public.admin_set_service_redemption_staff_v2(uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.admin_service_redemption_staff_v2(text),
  public.admin_set_service_redemption_staff_v2(uuid,uuid,boolean) to authenticated;
