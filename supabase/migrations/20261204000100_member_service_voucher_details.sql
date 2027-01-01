create function public.member_enterprise_service_voucher_details_v2()
returns table (
  issuance_id uuid,title text,points integer,status text,valid_until date,
  serial_number text,booking_conditions text,included_services text,
  valid_from date,booking_enabled boolean
)
language sql stable security definer set search_path=''
as $$
  select detail.*,v.valid_from,
    detail.status='issued' and a.released_at is null
      and exists (
        select 1
        from private.enterprise_service_member_preview_v2 m
        join public.enterprise_share_receipts r on r.id=v.receipt_id
        join public.enterprise_share_plans p on p.id=r.plan_id
        join private.approved_service_redemption_preview_v2 g on g.enterprise_id=p.enterprise_id
        where m.user_id=auth.uid()
      )
  from public.member_enterprise_service_vouchers_v2() detail
  join public.enterprise_service_assignments_v2 a on a.issuance_id=detail.issuance_id
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  order by a.assigned_at desc,detail.issuance_id;
$$;
revoke all on function public.member_enterprise_service_voucher_details_v2() from public,anon,authenticated,service_role;
grant execute on function public.member_enterprise_service_voucher_details_v2() to authenticated;
