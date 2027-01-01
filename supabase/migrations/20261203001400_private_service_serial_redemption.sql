create table private.enterprise_service_redemption_staff_v2 (
  enterprise_id uuid not null references public.enterprises(id),
  user_id uuid not null references public.profiles(id),
  primary key (enterprise_id,user_id)
);
alter table private.enterprise_service_redemption_staff_v2 enable row level security;
revoke all on private.enterprise_service_redemption_staff_v2
  from public,anon,authenticated,service_role;

create function private.redeem_enterprise_service_serial_v2(p_serial text)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_serial text := btrim(coalesce(p_serial,''));
  v_voucher uuid;
  v_status text;
  v_assignment uuid;
begin
  if v_actor is null or length(v_serial)<>36 then raise exception 'service_voucher_unavailable'; end if;

  select v.id,v.status::text into v_voucher,v_status
  from public.enterprise_service_vouchers v
  join public.enterprise_share_receipts r on r.id=v.receipt_id
  join public.enterprise_share_plans p on p.id=r.plan_id
  join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=p.enterprise_id and s.user_id=v_actor
  join public.enterprise_users e on e.enterprise_id=p.enterprise_id and e.user_id=v_actor
  join public.profiles actor on actor.id=v_actor and actor.is_active
  join public.enterprise_service_assignments_v2 a on a.voucher_id=v.id and a.released_at is null
  join private.enterprise_service_issuances_v2 i on i.id=a.issuance_id and i.cancelled_at is null
  where v.serial_number=v_serial and v.status in ('issued','redeemed')
  for update of v for share of s,e;
  if not found then raise exception 'service_voucher_unavailable'; end if;

  v_assignment:=public.enterprise_service_redeem_v2(v_voucher);
  if v_status='issued' then
    insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
    values(v_actor,'enterprise_staff','enterprise_service_redeemed_v2','enterprise_service_assignment',v_assignment::text);
  end if;
  return v_assignment;
end;
$$;
revoke all on function private.redeem_enterprise_service_serial_v2(text)
  from public,anon,authenticated,service_role;
