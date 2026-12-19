create function public.admin_enterprise_service_issuances_v2()
returns table (issuance_id uuid,title text,points integer,status text,valid_until date)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;

  return query
  select i.id,c.title,i.points,v.status::text,v.valid_until
  from private.enterprise_service_issuances_v2 i
  join public.reward_catalog c on c.id=i.reward_id
  join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  order by (v.status='issued') desc,a.assigned_at desc,i.id
  limit 100;
end;
$$;

create function public.admin_cancel_enterprise_service_issuance_v2(p_issuance uuid)
returns void language sql volatile security definer set search_path=''
as $$
  select private.cancel_enterprise_service_issuance_v2(p_issuance);
$$;

revoke all on function public.admin_enterprise_service_issuances_v2(),
  public.admin_cancel_enterprise_service_issuance_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_enterprise_service_issuances_v2(),
  public.admin_cancel_enterprise_service_issuance_v2(uuid) to authenticated;
