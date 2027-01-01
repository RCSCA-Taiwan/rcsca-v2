create table private.group_buy_preview_payment_reviews_v2 (
 report_id uuid primary key references public.group_buy_v2_payment_reports(id),
 reviewed_by uuid not null references auth.users(id),
 outcome text not null check(outcome in ('matched','mismatch')),
 test_reference text unique,
 note text,
 reviewed_at timestamptz not null default clock_timestamp(),
 check ((outcome='matched')=(test_reference is not null)),
 check (outcome<>'mismatch' or note is not null)
);
alter table private.group_buy_preview_payment_reviews_v2 enable row level security;
revoke all on private.group_buy_preview_payment_reviews_v2 from public,anon,authenticated,service_role;

create function public.member_report_group_buy_preview_payment_v2(
 p_order uuid,p_request uuid,p_amount numeric,p_transferred_at timestamptz,p_suffix text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_proposal uuid;
 v_order public.group_buy_v2_orders%rowtype;
 v_report public.group_buy_v2_payment_reports%rowtype;
begin
 if p_request is null or p_amount is null or p_amount<=0 or p_amount>=1000000000000
   or p_amount<>round(p_amount,2) or p_transferred_at is null or not isfinite(p_transferred_at)
   or p_transferred_at>statement_timestamp() or coalesce(p_suffix,'') !~ '^[0-9]{5}$'
 then raise exception 'invalid_group_buy_payment_report'; end if;

 select proposal_id into v_proposal from public.group_buy_v2_orders
   where id=p_order and buyer_id=v_actor and is_preview;
 if not found then raise exception 'group_buy_preview_order_unavailable'; end if;
 perform 1 from public.group_buy_proposals_v2 where id=v_proposal and status='scheduled' for update;
 if not found or not private.group_buy_checkout_preview_allowed_v2(v_proposal,v_actor)
 then raise exception 'group_buy_preview_unavailable'; end if;
 select * into strict v_order from public.group_buy_v2_orders where id=p_order for update;

 select * into v_report from public.group_buy_v2_payment_reports where order_id=p_order and request_id=p_request;
 if found then
   if (v_report.reported_amount,v_report.transferred_at,v_report.account_suffix)
      is distinct from (p_amount,p_transferred_at,p_suffix)
   then raise exception 'group_buy_payment_report_request_mismatch'; end if;
   return v_report.id;
 end if;
 if v_order.status<>'reserved' or v_order.expires_at<=clock_timestamp()
 then raise exception 'group_buy_preview_order_unavailable'; end if;
 if exists(select 1 from public.group_buy_v2_payment_reports p
   left join private.group_buy_preview_payment_reviews_v2 r on r.report_id=p.id
   where p.order_id=p_order and r.outcome is distinct from 'mismatch')
 then raise exception 'group_buy_payment_report_exists'; end if;

 insert into public.group_buy_v2_payment_reports(order_id,request_id,reported_amount,transferred_at,account_suffix)
   values(p_order,p_request,p_amount,p_transferred_at,p_suffix) returning * into v_report;
 return v_report.id;
end;
$$;

create function public.my_group_buy_preview_payment_reports_v2()
returns table (order_id uuid,report_id uuid,reported_amount numeric,outcome text,note text)
language sql stable security definer set search_path=''
as $$
 select o.id,p.id,p.reported_amount,coalesce(r.outcome,'pending'),r.note
 from public.group_buy_v2_orders o
 join lateral(select x.* from public.group_buy_v2_payment_reports x where x.order_id=o.id
   order by x.created_at desc,x.id desc limit 1) p on true
 left join private.group_buy_preview_payment_reviews_v2 r on r.report_id=p.id
 where o.buyer_id=auth.uid() and o.is_preview
 order by o.created_at desc,o.id limit 50
$$;

create function public.admin_group_buy_preview_payment_queue_v2()
returns table (report_id uuid,order_id uuid,title text,reported_amount numeric,expected_amount numeric,
 transferred_at timestamptz,account_suffix text,outcome text)
language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_admin('admin')
  or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=auth.uid())
 then raise exception 'admin_required'; end if;
 return query
 select x.id,o.id,p.title,x.reported_amount,o.product_total+o.shipping_fee,x.transferred_at,x.account_suffix,
   coalesce(r.outcome,'pending')
 from public.group_buy_v2_payment_reports x
 join public.group_buy_v2_orders o on o.id=x.order_id and o.is_preview
 join public.group_buy_proposals_v2 p on p.id=o.proposal_id
 left join private.group_buy_preview_payment_reviews_v2 r on r.report_id=x.id
 order by (r.report_id is null) desc,x.created_at desc,x.id limit 100;
end;
$$;

create function public.admin_review_group_buy_preview_payment_v2(
 p_report uuid,p_outcome text,p_reference text,p_note text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_order uuid;
 v_reported numeric;
 v_expected numeric;
 v_previous private.group_buy_preview_payment_reviews_v2%rowtype;
 v_reference text:=nullif(btrim(p_reference),'');
 v_note text:=nullif(btrim(p_note),'');
begin
 if v_actor is null or not private.is_admin('admin')
  or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=v_actor)
 then raise exception 'admin_required'; end if;
 if p_outcome is null or p_outcome not in ('matched','mismatch') or length(v_note)>500
   or (p_outcome='matched' and coalesce(v_reference,'') !~ '^TEST-[A-Z0-9-]{1,48}$')
   or (p_outcome='mismatch' and (v_reference is not null or v_note is null))
 then raise exception 'invalid_group_buy_payment_review'; end if;

 select o.id,x.reported_amount,o.product_total+o.shipping_fee into v_order,v_reported,v_expected
 from public.group_buy_v2_payment_reports x
 join public.group_buy_v2_orders o on o.id=x.order_id and o.is_preview
 where x.id=p_report for update of o;
 if not found then raise exception 'group_buy_preview_order_unavailable'; end if;

 select * into v_previous from private.group_buy_preview_payment_reviews_v2 where report_id=p_report;
 if found then
   if (v_previous.outcome,v_previous.test_reference,v_previous.note) is distinct from (p_outcome,v_reference,v_note)
   then raise exception 'group_buy_payment_already_reviewed'; end if;
   return;
 end if;
 if p_outcome='matched' and v_reported<>v_expected then raise exception 'group_buy_payment_amount_mismatch'; end if;

 insert into private.group_buy_preview_payment_reviews_v2(report_id,reviewed_by,outcome,test_reference,note)
   values(p_report,v_actor,p_outcome,v_reference,v_note);
 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
   values(v_actor,'admin','group_buy_preview_payment_'||p_outcome,'group_buy_payment_report',p_report::text);
end;
$$;

revoke all on function public.member_report_group_buy_preview_payment_v2(uuid,uuid,numeric,timestamptz,text),
 public.my_group_buy_preview_payment_reports_v2(),public.admin_group_buy_preview_payment_queue_v2(),
 public.admin_review_group_buy_preview_payment_v2(uuid,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.member_report_group_buy_preview_payment_v2(uuid,uuid,numeric,timestamptz,text),
 public.my_group_buy_preview_payment_reports_v2(),public.admin_group_buy_preview_payment_queue_v2(),
 public.admin_review_group_buy_preview_payment_v2(uuid,text,text,text) to authenticated;
