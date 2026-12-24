create table private.group_buy_formal_payment_preview_reports_v2 (
  report_id uuid primary key references public.group_buy_v2_payment_reports(id)
);
alter table private.group_buy_formal_payment_preview_reports_v2 enable row level security;
revoke all on private.group_buy_formal_payment_preview_reports_v2 from public,anon,authenticated,service_role;

create function public.admin_group_buy_formal_payment_queue_v3(p_filter text,p_offset integer)
returns table (
  report_id uuid,order_id uuid,title text,expected_amount numeric,reported_amount numeric,
  transferred_at timestamptz,account_suffix text,expires_at timestamptz,review_state text,
  review_enabled boolean
)
language sql stable security definer set search_path=''
as $$
  select q.report_id,q.order_id,q.title,q.expected_amount,q.reported_amount,q.transferred_at,
    q.account_suffix,q.expires_at,q.review_state,g.report_id is not null
  from public.admin_group_buy_formal_payment_queue_v2(p_filter,p_offset) with ordinality q
  left join private.group_buy_formal_payment_preview_reports_v2 g on g.report_id=q.report_id
  order by q.ordinality;
$$;

create function public.admin_review_group_buy_formal_payment_preview_v2(
  p_report uuid,p_request uuid,p_decision text,p_bank_amount numeric,p_bank_reference text,
  p_note text,p_confirmed_bank_record boolean
)
returns text language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') or not exists (
    select 1 from public.group_buy_v2_staff_permissions s
    where s.user_id=auth.uid() and s.permission='verify_payment'
  ) then raise exception 'group_buy_payment_staff_required'; end if;

  perform 1 from private.group_buy_formal_payment_preview_reports_v2 where report_id=p_report for share;
  if not found then raise exception 'group_buy_formal_payment_review_closed'; end if;
  if p_decision='verified' and p_confirmed_bank_record is distinct from true
  then raise exception 'group_buy_payment_bank_confirmation_required'; end if;

  return private.group_buy_review_formal_payment_v2(
    p_report,p_request,p_decision,p_bank_amount,p_bank_reference,p_note
  );
end;
$$;

revoke all on function public.admin_group_buy_formal_payment_queue_v3(text,integer),
  public.admin_review_group_buy_formal_payment_preview_v2(uuid,uuid,text,numeric,text,text,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_formal_payment_queue_v3(text,integer),
  public.admin_review_group_buy_formal_payment_preview_v2(uuid,uuid,text,numeric,text,text,boolean)
  to authenticated;
