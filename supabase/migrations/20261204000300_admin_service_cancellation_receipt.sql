create function public.admin_cancel_service_issuance_receipt_v2(p_issuance uuid)
returns table (issuance_id uuid, refunded_points integer, points_expires_at timestamptz, cancelled_at timestamptz)
language plpgsql volatile security definer set search_path=''
as $$
begin
  perform private.cancel_enterprise_service_issuance_v2(p_issuance);
  return query
  select i.id,t.points::integer,t.expires_at,i.cancelled_at
  from private.enterprise_service_issuances_v2 i
  join public.point_transactions t on t.source_id=i.id and t.user_id=i.user_id
    and t.source_type='enterprise_service_refund_v2' and t.tx_type='adjust'
    and t.points=i.points and t.expires_at=i.points_expires_at
  where i.id=p_issuance and i.cancelled_at is not null;
  if not found then raise exception 'service_refund_receipt_unavailable'; end if;
end;
$$;
revoke all on function public.admin_cancel_service_issuance_receipt_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_cancel_service_issuance_receipt_v2(uuid) to authenticated;
