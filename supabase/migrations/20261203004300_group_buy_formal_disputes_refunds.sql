-- Private transaction paths. No client grants or bank transfers.
alter table public.group_buy_v2_disputes add column request_id uuid;
create unique index group_buy_v2_dispute_request_unique
 on public.group_buy_v2_disputes(order_id,request_id) where request_id is not null;

alter table public.group_buy_v2_refunds add column dispute_id uuid references public.group_buy_v2_disputes(id);

create table private.group_buy_v2_delivery_clearances (
 order_id uuid primary key references public.group_buy_v2_orders(id),
 request_id uuid not null,
 confirmed_by uuid not null references auth.users(id),
 confirmed_at timestamptz not null,
 evidence text not null check(length(btrim(evidence)) between 1 and 2000)
);
alter table private.group_buy_v2_delivery_clearances enable row level security;
revoke all on private.group_buy_v2_delivery_clearances from public,anon,authenticated,service_role;

-- Use the same campaign-then-order lock as payout, reservations and fulfillment.
create function private.lock_group_buy_formal_post_delivery_order_v2(p_order uuid)
returns public.group_buy_v2_orders language plpgsql security invoker set search_path=''
as $$
declare v_order public.group_buy_v2_orders%rowtype;
begin
 perform 1 from public.group_buy_proposals_v2 p
 join public.group_buy_v2_orders o on o.proposal_id=p.id
 where o.id=p_order and not o.is_preview and p.status in ('open','closed')
 for update of p;
 if not found then raise exception 'group_buy_formal_order_unavailable'; end if;
 select * into strict v_order from public.group_buy_v2_orders where id=p_order for update;
 if v_order.status not in ('shipped','delivered') or v_order.paid_at is null
   or v_order.verified_by is null or nullif(btrim(v_order.payment_reference),'') is null
   or v_order.shipped_at is null
 then raise exception 'group_buy_formal_order_unavailable'; end if;
 return v_order;
end;
$$;

create function private.group_buy_open_formal_dispute_v2(p_order uuid,p_request uuid,p_reason text)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_reason text:=btrim(coalesce(p_reason,''));
 v_order public.group_buy_v2_orders%rowtype;
 v_dispute public.group_buy_v2_disputes%rowtype;
 v_id uuid;
begin
 if v_actor is null or not exists(select 1 from public.group_buy_v2_orders
  where id=p_order and buyer_id=v_actor and not is_preview)
 then raise exception 'group_buy_formal_order_unavailable'; end if;
 if p_request is null or length(v_reason) not between 1 and 2000
 then raise exception 'group_buy_invalid_dispute_reason'; end if;
 v_order:=private.lock_group_buy_formal_post_delivery_order_v2(p_order);
 select * into v_dispute from public.group_buy_v2_disputes where order_id=p_order and request_id=p_request;
 if found then
   if v_dispute.opened_by<>v_actor or v_dispute.reason<>v_reason
   then raise exception 'group_buy_dispute_request_mismatch'; end if;
   return v_dispute.id;
 end if;
 if v_order.dispute_window_closed_at is not null or exists(
   select 1 from public.group_buy_v2_settlements where proposal_id=v_order.proposal_id and status in ('approved','paid')
 ) then raise exception 'group_buy_dispute_window_closed'; end if;
 if exists(select 1 from public.group_buy_v2_disputes where order_id=p_order and status='open')
 then raise exception 'group_buy_dispute_already_open'; end if;
 insert into public.group_buy_v2_disputes(order_id,request_id,opened_by,reason)
 values(p_order,p_request,v_actor,v_reason) returning id into v_id;
 update public.group_buy_v2_settlements set status='void',hold_reason='Dispute opened; regenerate draft'
 where proposal_id=v_order.proposal_id and status in ('draft','under_review','held');
 return v_id;
end;
$$;

create function private.group_buy_request_formal_refund_v2(
 p_dispute uuid,p_request uuid,p_product numeric,p_shipping numeric,p_note text
)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_order public.group_buy_v2_orders%rowtype;
 v_dispute public.group_buy_v2_disputes%rowtype;
 v_existing public.group_buy_v2_refunds%rowtype;
 v_id uuid;
 v_note text:=btrim(coalesce(p_note,''));
begin
 if not exists(select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='review_refund')
 then raise exception 'group_buy_refund_staff_required'; end if;
 select * into v_dispute from public.group_buy_v2_disputes where id=p_dispute and request_id is not null;
 if not found then raise exception 'group_buy_formal_dispute_unavailable'; end if;
 v_order:=private.lock_group_buy_formal_post_delivery_order_v2(v_dispute.order_id);
 select * into strict v_dispute from public.group_buy_v2_disputes where id=p_dispute for update;
 select * into v_existing from public.group_buy_v2_refunds where order_id=v_order.id and request_id=p_request;
 if found then
   if v_existing.dispute_id is distinct from p_dispute
   then raise exception 'group_buy_refund_request_mismatch'; end if;
 elsif v_dispute.status<>'open' or v_order.dispute_window_closed_at is not null then
   raise exception 'group_buy_formal_dispute_unavailable';
 end if;
 v_id:=public.group_buy_v2_request_refund(v_order.id,p_request,v_actor,p_product,p_shipping,v_note);
 if v_existing.id is null then
   update public.group_buy_v2_refunds set dispute_id=p_dispute where id=v_id;
 end if;
 return v_id;
end;
$$;

create function private.group_buy_review_formal_refund_v2(
 p_refund uuid,p_decision text,p_amount numeric,p_reference text,p_note text
)
returns text language plpgsql security invoker set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_refund public.group_buy_v2_refunds%rowtype;
 v_note text:=btrim(coalesce(p_note,''));
begin
 if not exists(select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='review_refund')
 then raise exception 'group_buy_refund_staff_required'; end if;
 select * into v_refund from public.group_buy_v2_refunds where id=p_refund and dispute_id is not null;
 if not found then raise exception 'group_buy_formal_refund_unavailable'; end if;
 perform private.lock_group_buy_formal_post_delivery_order_v2(v_refund.order_id);
 if length(v_note) not between 1 and 2000 or length(btrim(coalesce(p_reference,'')))>160
   or p_decision not in ('paid','rejected') or p_decision is null
   or (p_decision='rejected' and p_amount is not null)
 then raise exception 'group_buy_invalid_refund_review'; end if;
 if p_decision='paid' and p_amount is distinct from v_refund.product_amount+v_refund.shipping_amount
 then raise exception 'group_buy_refund_amount_mismatch'; end if;
 return public.group_buy_v2_review_refund(p_refund,p_decision,v_note,p_reference);
end;
$$;

create function private.group_buy_resolve_formal_dispute_v2(p_dispute uuid,p_resolution text)
returns void language plpgsql security invoker set search_path=''
as $$
declare v_actor uuid:=auth.uid(); v_order uuid;
begin
 if not exists(select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='resolve_dispute')
 then raise exception 'group_buy_dispute_staff_required'; end if;
 if length(btrim(coalesce(p_resolution,''))) not between 1 and 2000
 then raise exception 'group_buy_invalid_dispute_resolution'; end if;
 select order_id into v_order from public.group_buy_v2_disputes where id=p_dispute and request_id is not null;
 if not found then raise exception 'group_buy_formal_dispute_unavailable'; end if;
 perform private.lock_group_buy_formal_post_delivery_order_v2(v_order);
 perform public.group_buy_v2_resolve_dispute(p_dispute,btrim(p_resolution));
end;
$$;

-- Staff record their verification of the applicable window and delivery evidence.
-- Never infer an elapsed period from dispatch or buyer confirmation alone.
create function private.group_buy_record_delivery_clearance_v2(p_order uuid,p_request uuid,p_evidence text)
returns timestamptz language plpgsql security invoker set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_evidence text:=btrim(coalesce(p_evidence,''));
 v_order public.group_buy_v2_orders%rowtype;
 v_previous private.group_buy_v2_delivery_clearances%rowtype;
 v_now timestamptz;
begin
 if not exists(select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='approve_settlement')
 then raise exception 'group_buy_clearance_staff_required'; end if;
 if p_request is null or length(v_evidence) not between 1 and 2000
 then raise exception 'group_buy_clearance_evidence_required'; end if;
 v_order:=private.lock_group_buy_formal_post_delivery_order_v2(p_order);
 select * into v_previous from private.group_buy_v2_delivery_clearances where order_id=p_order;
 if found then
   if (v_previous.request_id,v_previous.confirmed_by,v_previous.evidence) is distinct from (p_request,v_actor,v_evidence)
   then raise exception 'group_buy_clearance_already_recorded'; end if;
   return v_previous.confirmed_at;
 end if;
 v_now:=clock_timestamp();
 if v_order.status<>'delivered' or v_order.delivered_at is null or v_order.delivered_at>v_now
   or v_order.dispute_window_closed_at is not null
 then raise exception 'group_buy_delivery_clearance_unavailable'; end if;
 if exists(select 1 from public.group_buy_v2_disputes where order_id=p_order and status='open')
   or exists(select 1 from public.group_buy_v2_refunds where order_id=p_order and status='pending')
 then raise exception 'group_buy_delivery_clearance_held'; end if;
 insert into private.group_buy_v2_delivery_clearances(order_id,request_id,confirmed_by,confirmed_at,evidence)
 values(p_order,p_request,v_actor,v_now,v_evidence);
 update public.group_buy_v2_orders set dispute_window_closed_at=v_now where id=p_order;
 return v_now;
end;
$$;

revoke all on function private.lock_group_buy_formal_post_delivery_order_v2(uuid),
 private.group_buy_open_formal_dispute_v2(uuid,uuid,text),
 private.group_buy_request_formal_refund_v2(uuid,uuid,numeric,numeric,text),
 private.group_buy_review_formal_refund_v2(uuid,text,numeric,text,text),
 private.group_buy_resolve_formal_dispute_v2(uuid,text),
 private.group_buy_record_delivery_clearance_v2(uuid,uuid,text) from public,anon,authenticated,service_role;
