create table private.group_buy_payment_report_decisions_v2 (
 report_id uuid primary key references public.group_buy_v2_payment_reports(id),
 request_id uuid not null,
 operator_id uuid not null references auth.users(id),
 decision text not null check(decision in ('verified','rejected')),
 bank_reference text,
 bank_amount numeric(14,2),
 note text,
 decided_at timestamptz not null default clock_timestamp(),
 check ((decision='verified' and bank_reference is not null and bank_amount is not null)
     or (decision='rejected' and bank_reference is null and bank_amount is null and note is not null))
);
alter table private.group_buy_payment_report_decisions_v2 enable row level security;
revoke all on private.group_buy_payment_report_decisions_v2 from public,anon,authenticated,service_role;

create function private.group_buy_report_payment_v2(
 p_order uuid,p_request uuid,p_reported_amount numeric,p_transferred_at timestamptz,p_suffix text
)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_proposal uuid;
 v_order public.group_buy_v2_orders%rowtype;
 v_report public.group_buy_v2_payment_reports%rowtype;
begin
 if v_actor is null or p_request is null or p_reported_amount is null or p_reported_amount<=0
   or p_reported_amount>=1000000000000 or p_reported_amount<>round(p_reported_amount,2)
   or p_transferred_at is null or not isfinite(p_transferred_at)
   or p_transferred_at>statement_timestamp() or coalesce(p_suffix,'') !~ '^[0-9]{5}$'
 then raise exception 'invalid_group_buy_payment_report'; end if;

 select proposal_id into v_proposal from public.group_buy_v2_orders
   where id=p_order and buyer_id=v_actor and not is_preview;
 if not found then raise exception 'group_buy_payment_order_unavailable'; end if;
 perform 1 from public.group_buy_proposals_v2 where id=v_proposal for update;
 select * into strict v_order from public.group_buy_v2_orders where id=p_order for update;
 select * into v_report from public.group_buy_v2_payment_reports where order_id=p_order and request_id=p_request;
 if found then
   if (v_report.reported_amount,v_report.transferred_at,v_report.account_suffix)
     is distinct from (p_reported_amount,p_transferred_at,p_suffix)
   then raise exception 'group_buy_payment_report_request_mismatch'; end if;
   return v_report.id;
 end if;

 if v_order.status<>'reserved' or v_order.expires_at<=clock_timestamp()
 then raise exception 'group_buy_payment_order_unavailable'; end if;
 if exists (
   select 1 from public.group_buy_v2_payment_reports p
   left join private.group_buy_payment_report_decisions_v2 d on d.report_id=p.id
   where p.order_id=p_order and d.decision is distinct from 'rejected'
 ) then raise exception 'group_buy_payment_report_exists'; end if;

 insert into public.group_buy_v2_payment_reports(order_id,request_id,reported_amount,transferred_at,account_suffix)
 values(p_order,p_request,p_reported_amount,p_transferred_at,p_suffix)
 returning * into v_report;
 return v_report.id;
end;
$$;

create function private.group_buy_review_formal_payment_v2(
 p_report uuid,p_request uuid,p_decision text,p_bank_amount numeric,p_bank_reference text,p_note text
)
returns text language plpgsql security invoker set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_order public.group_buy_v2_orders%rowtype;
 v_report public.group_buy_v2_payment_reports%rowtype;
 v_previous private.group_buy_payment_report_decisions_v2%rowtype;
 v_proposal uuid;
 v_order_id uuid;
 v_reference text:=nullif(btrim(p_bank_reference),'');
 v_note text:=nullif(btrim(p_note),'');
begin
 if v_actor is null or not exists(select 1 from public.group_buy_v2_staff_permissions
   where user_id=v_actor and permission='verify_payment') then raise exception 'group_buy_payment_staff_required'; end if;
 if p_request is null or p_decision is null or p_decision not in ('verified','rejected')
   or length(v_note)>1000
   or (p_decision='verified' and (p_bank_amount is null or p_bank_amount<=0 or p_bank_amount>=1000000000000
     or p_bank_amount<>round(p_bank_amount,2) or coalesce(length(v_reference),0) not between 1 and 200))
   or (p_decision='rejected' and (p_bank_amount is not null or v_reference is not null or v_note is null))
 then raise exception 'invalid_group_buy_payment_review'; end if;

 select o.proposal_id,o.id into v_proposal,v_order_id
 from public.group_buy_v2_payment_reports r join public.group_buy_v2_orders o on o.id=r.order_id
 where r.id=p_report and not o.is_preview;
 if not found then raise exception 'group_buy_payment_order_unavailable'; end if;
 perform 1 from public.group_buy_proposals_v2 where id=v_proposal for update;
 select * into strict v_order from public.group_buy_v2_orders where id=v_order_id for update;
 select * into strict v_report from public.group_buy_v2_payment_reports where id=p_report for update;
 select * into v_previous from private.group_buy_payment_report_decisions_v2 where report_id=p_report;
 if found then
   if (v_previous.request_id,v_previous.operator_id,v_previous.decision,v_previous.bank_amount,v_previous.bank_reference,v_previous.note)
     is distinct from (p_request,v_actor,p_decision,p_bank_amount,v_reference,v_note)
   then raise exception 'group_buy_payment_already_reviewed'; end if;
   return v_previous.decision;
 end if;

 if p_decision='verified' then
   if v_report.reported_amount is distinct from p_bank_amount
     or v_order.product_total+v_order.shipping_fee is distinct from p_bank_amount
   then raise exception 'group_buy_payment_amount_mismatch'; end if;
   if v_order.status<>'reserved' or v_order.expires_at<=clock_timestamp()
   then raise exception 'group_buy_payment_requires_exception_review'; end if;
   -- Atomic with the order event and the existing globally unique reference.
   perform public.group_buy_v2_transition(v_order.id,p_request,v_actor,'bank_verified',p_bank_amount,v_reference);
 end if;

 insert into private.group_buy_payment_report_decisions_v2(report_id,request_id,operator_id,decision,bank_reference,bank_amount,note)
 values(p_report,p_request,v_actor,p_decision,v_reference,p_bank_amount,v_note);
 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
 values(v_actor,'staff','group_buy_payment_report_'||p_decision,'group_buy_payment_report',p_report::text);
 return p_decision;
end;
$$;

revoke all on function private.group_buy_report_payment_v2(uuid,uuid,numeric,timestamptz,text),
 private.group_buy_review_formal_payment_v2(uuid,uuid,text,numeric,text,text)
 from public,anon,authenticated,service_role;
