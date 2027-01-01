create function public.admin_record_group_buy_shipping_reconciliation_v2(
  p_proposal uuid,p_request uuid,p_received numeric,p_refunded numeric,p_evidence text
)
returns uuid language sql volatile security definer set search_path=''
as $$
  select private.group_buy_record_shipping_reconciliation_v2(
    p_proposal,p_request,p_received,p_refunded,p_evidence
  );
$$;
revoke all on function public.admin_record_group_buy_shipping_reconciliation_v2(uuid,uuid,numeric,numeric,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_record_group_buy_shipping_reconciliation_v2(uuid,uuid,numeric,numeric,text) to authenticated;
