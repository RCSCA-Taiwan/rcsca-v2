create function public.admin_enterprise_service_issuance_details_v2()
returns table (
  issuance_id uuid,title text,points integer,status text,valid_until date,
  refunded_points integer,points_expires_at timestamptz,cancelled_at timestamptz
)
language sql stable security definer set search_path=''
as $$
  select detail.issuance_id,detail.title,detail.points,detail.status,detail.valid_until,
    t.points::integer,t.expires_at,i.cancelled_at
  from public.admin_enterprise_service_issuances_v2() with ordinality detail
  join private.enterprise_service_issuances_v2 i on i.id=detail.issuance_id
  left join public.point_transactions t on t.source_id=i.id and t.user_id=i.user_id
    and t.source_type='enterprise_service_refund_v2' and t.tx_type='adjust'
    and t.points=i.points and t.expires_at=i.points_expires_at
    and i.cancelled_at is not null
  order by detail.ordinality;
$$;
revoke all on function public.admin_enterprise_service_issuance_details_v2() from public,anon,authenticated,service_role;
grant execute on function public.admin_enterprise_service_issuance_details_v2() to authenticated;
