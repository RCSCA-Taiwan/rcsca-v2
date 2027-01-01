create table private.enterprise_service_redemption_preview_v2 (
  enterprise_id uuid primary key references public.enterprises(id) on delete cascade
);
alter table private.enterprise_service_redemption_preview_v2 enable row level security;
revoke all on private.enterprise_service_redemption_preview_v2 from public,anon,authenticated,service_role;

create function public.partner_service_redemption_preview_v2()
returns boolean language sql stable security definer set search_path=''
as $$
  select exists (
    select 1 from private.enterprise_service_redemption_preview_v2 p
    join private.enterprise_service_redemption_staff_v2 s on s.enterprise_id=p.enterprise_id
    join public.enterprise_users e on e.enterprise_id=p.enterprise_id and e.user_id=s.user_id
    join public.profiles a on a.id=s.user_id and a.is_active
    where s.user_id=auth.uid()
  )
$$;

create function public.partner_redeem_service_preview_v2(p_serial text)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_serial text := btrim(coalesce(p_serial,''));
begin
  if auth.uid() is null or length(v_serial)<>36 then raise exception 'service_voucher_unavailable'; end if;
  perform 1
  from private.enterprise_service_redemption_preview_v2 g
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
revoke all on function public.partner_service_redemption_preview_v2(),
  public.partner_redeem_service_preview_v2(text) from public,anon,authenticated,service_role;
grant execute on function public.partner_service_redemption_preview_v2(),
  public.partner_redeem_service_preview_v2(text) to authenticated;
