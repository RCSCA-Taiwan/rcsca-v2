create function public.partner_redeem_service_receipt_v2(p_serial text)
returns table (assignment_id uuid, redeemed_at timestamptz)
language plpgsql security definer set search_path=''
as $$
declare
  v_assignment uuid;
begin
  v_assignment := public.partner_redeem_service_preview_v2(p_serial);
  return query
  select a.id,v.redeemed_at
  from public.enterprise_service_assignments_v2 a
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  where a.id=v_assignment and v.status='redeemed' and v.redeemed_at is not null;
  if not found then raise exception 'service_voucher_unavailable'; end if;
end;
$$;
revoke all on function public.partner_redeem_service_receipt_v2(text) from public,anon,authenticated,service_role;
grant execute on function public.partner_redeem_service_receipt_v2(text) to authenticated;
