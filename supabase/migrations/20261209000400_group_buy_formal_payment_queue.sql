create function public.admin_group_buy_formal_payment_queue_v2(p_filter text,p_offset integer)
returns table (
  report_id uuid,order_id uuid,title text,expected_amount numeric,reported_amount numeric,
  transferred_at timestamptz,account_suffix text,expires_at timestamptz,review_state text
)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') or not exists (
    select 1 from public.group_buy_v2_staff_permissions s where s.user_id=auth.uid() and s.permission='verify_payment'
  ) then raise exception 'group_buy_payment_staff_required'; end if;
  if p_filter is null or p_filter not in ('all','pending','exception') or p_offset is null or p_offset<0 then
    raise exception 'group_buy_payment_invalid_page';
  end if;

  return query
  select r.id,o.id,p.title::text,o.product_total+o.shipping_fee,r.reported_amount,
    r.transferred_at,r.account_suffix,o.expires_at,
    case when s.is_exception then 'exception' else 'pending' end
  from public.group_buy_v2_payment_reports r
  join public.group_buy_v2_orders o on o.id=r.order_id
  join public.group_buy_proposals_v2 p on p.id=o.proposal_id
  cross join lateral (
    select o.status<>'reserved' or o.expires_at<=statement_timestamp()
      or r.reported_amount is distinct from o.product_total+o.shipping_fee as is_exception
  ) s
  where not o.is_preview and not exists (
    select 1 from private.group_buy_payment_report_decisions_v2 d where d.report_id=r.id
  ) and (p_filter='all' or (p_filter='exception' and s.is_exception) or (p_filter='pending' and not s.is_exception))
  order by r.created_at,r.id
  limit 26 offset p_offset;
end;
$$;
revoke all on function public.admin_group_buy_formal_payment_queue_v2(text,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_formal_payment_queue_v2(text,integer) to authenticated;
