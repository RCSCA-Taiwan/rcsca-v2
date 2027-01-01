create table private.group_buy_preview_shipments_v2 (
 order_id uuid primary key references public.group_buy_v2_orders(id),
 dispatched_by uuid not null references auth.users(id),
 carrier text not null check(length(carrier) between 1 and 80),
 test_tracking text not null check(test_tracking ~ '^TEST-[A-Z0-9-]{1,48}$'),
 dispatched_at timestamptz not null default clock_timestamp(),
 received_at timestamptz
);
alter table private.group_buy_preview_shipments_v2 enable row level security;
revoke all on private.group_buy_preview_shipments_v2 from public,anon,authenticated,service_role;

create view private.group_buy_preview_paid_orders_v2 with (security_invoker=true) as
select o.id as order_id,o.proposal_id,o.status,o.expires_at
from public.group_buy_v2_orders o where o.is_preview and exists (
 select 1 from public.group_buy_v2_payment_reports r
 join private.group_buy_preview_payment_reviews_v2 v on v.report_id=r.id and v.outcome='matched'
 where r.order_id=o.id
);
revoke all on private.group_buy_preview_paid_orders_v2 from public,anon,authenticated,service_role;

create function public.my_group_buy_preview_dispatch_queue_v2()
returns table(order_id uuid,title text,quantity integer,method text,recipient_name text,recipient_phone text,
 address text,store_chain text,store_code text,store_name text,carrier text,test_tracking text,received boolean)
language sql stable security definer set search_path=''
as $$
 select o.order_id,p.title,base.quantity,f.method,case when s.order_id is null then f.recipient_name end,case when s.order_id is null then f.recipient_phone end,
 case when s.order_id is null then f.address end,case when s.order_id is null then f.store_chain end,
 case when s.order_id is null then f.store_code end,case when s.order_id is null then f.store_name end,s.carrier,s.test_tracking,s.received_at is not null
 from private.group_buy_preview_paid_orders_v2 o
 join public.group_buy_v2_orders base on base.id=o.order_id
 join public.group_buy_proposals_v2 p on p.id=o.proposal_id and p.status='scheduled'
 join private.group_buy_checkout_preview_slots_v2 gate on gate.proposal_id=p.id
 join public.profiles owner on owner.id=p.proposer_user_id and owner.is_active
 join public.group_buy_v2_fulfillment f on f.order_id=o.order_id
 left join private.group_buy_preview_shipments_v2 s on s.order_id=o.order_id
 where p.proposer_user_id=auth.uid()
   and ((p.proposer_category='individual_member' and (private.member_points_wallet(auth.uid())->>'status')='active_cycle')
     or (p.proposer_category='enterprise_shop' and exists (
       select 1 from public.enterprises e join public.enterprise_users u on u.enterprise_id=e.id
       where e.id=p.enterprise_id and e.status='approved' and u.user_id=auth.uid() and u.role in ('admin','editor')
     )))
   and (s.order_id is not null or (o.status='reserved' and o.expires_at>now()))
 order by (s.order_id is null) desc,base.created_at desc,o.order_id limit 100
$$;

create function public.seller_dispatch_group_buy_preview_v2(p_order uuid,p_carrier text,p_tracking text)
returns void language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_proposal public.group_buy_proposals_v2%rowtype;
 v_order public.group_buy_v2_orders%rowtype;
 v_previous private.group_buy_preview_shipments_v2%rowtype;
 v_carrier text:=btrim(coalesce(p_carrier,''));
 v_tracking text:=btrim(coalesce(p_tracking,''));
begin
 if length(v_carrier) not between 1 and 80 or v_tracking !~ '^TEST-[A-Z0-9-]{1,48}$'
 then raise exception 'invalid_group_buy_preview_tracking'; end if;
 select p.* into v_proposal from public.group_buy_proposals_v2 p
 join public.group_buy_v2_orders o on o.proposal_id=p.id and o.is_preview
 join private.group_buy_checkout_preview_slots_v2 g on g.proposal_id=p.id
 where o.id=p_order and p.proposer_user_id=v_actor and p.status='scheduled'
 for update of p;
 if not found then raise exception 'group_buy_preview_order_unavailable'; end if;
 perform private.assert_group_buy_applicant_v2(v_proposal);
 select * into strict v_order from public.group_buy_v2_orders where id=p_order for update;
 select * into v_previous from private.group_buy_preview_shipments_v2 where order_id=p_order;
 if found then
   if (v_previous.carrier,v_previous.test_tracking) is distinct from (v_carrier,v_tracking)
   then raise exception 'group_buy_preview_dispatch_mismatch'; end if;
   return;
 end if;
 if v_order.status<>'reserved' or v_order.expires_at<=clock_timestamp()
   or not exists(select 1 from private.group_buy_preview_paid_orders_v2 where order_id=p_order)
 then raise exception 'group_buy_preview_order_unavailable'; end if;
 insert into private.group_buy_preview_shipments_v2(order_id,dispatched_by,carrier,test_tracking)
   values(p_order,v_actor,v_carrier,v_tracking);
 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
   values(v_actor,'seller','group_buy_preview_dispatched','group_buy_order',p_order::text);
end;
$$;

create function public.member_receive_group_buy_preview_v2(p_order uuid)
returns void language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=auth.uid();
begin
 perform 1 from public.group_buy_v2_orders where id=p_order and buyer_id=v_actor and is_preview for update;
 if not found then raise exception 'group_buy_preview_order_unavailable'; end if;
 update private.group_buy_preview_shipments_v2 set received_at=clock_timestamp()
 where order_id=p_order and received_at is null;
 if found then
   insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
     values(v_actor,'member','group_buy_preview_received','group_buy_order',p_order::text);
 elsif not exists(select 1 from private.group_buy_preview_shipments_v2 where order_id=p_order) then
   raise exception 'group_buy_preview_order_unavailable';
 end if;
end;
$$;

create function public.my_group_buy_preview_shipments_v2()
returns table(order_id uuid,carrier text,test_tracking text,dispatched_at timestamptz,received_at timestamptz)
language sql stable security definer set search_path=''
as $$
 select s.order_id,s.carrier,s.test_tracking,s.dispatched_at,s.received_at
 from private.group_buy_preview_shipments_v2 s
 join public.group_buy_v2_orders o on o.id=s.order_id and o.is_preview
 where o.buyer_id=auth.uid()
 order by s.dispatched_at desc,s.order_id limit 50
$$;

create or replace function public.member_cancel_group_buy_preview_order_v2(p_order uuid)
returns text language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_proposal uuid;
 v_order public.group_buy_v2_orders%rowtype;
begin
 select proposal_id into v_proposal from public.group_buy_v2_orders
 where id=p_order and buyer_id=v_actor and is_preview;
 if not found then raise exception 'group_buy_preview_order_unavailable'; end if;

 -- Match reservation and transition lock ordering.
 perform 1 from public.group_buy_proposals_v2 where id=v_proposal for update;
 select * into v_order from public.group_buy_v2_orders
 where id=p_order and buyer_id=v_actor and is_preview for update;
 if not found then raise exception 'group_buy_preview_order_unavailable'; end if;
 if exists(select 1 from private.group_buy_preview_shipments_v2 where order_id=p_order)
 then raise exception 'group_buy_preview_already_dispatched'; end if;
 if v_order.status in ('cancelled','expired') then return v_order.status; end if;
 if v_order.status<>'reserved' then raise exception 'group_buy_preview_order_unavailable'; end if;

 return public.group_buy_v2_transition(p_order,p_order,v_actor,
   case when v_order.expires_at<=clock_timestamp() then 'expire' else 'cancel' end,null,null);
end;
$$;

revoke all on function public.my_group_buy_preview_dispatch_queue_v2(),
 public.seller_dispatch_group_buy_preview_v2(uuid,text,text),public.member_receive_group_buy_preview_v2(uuid),
 public.my_group_buy_preview_shipments_v2() from public,anon,authenticated,service_role;
grant execute on function public.my_group_buy_preview_dispatch_queue_v2(),
 public.seller_dispatch_group_buy_preview_v2(uuid,text,text),public.member_receive_group_buy_preview_v2(uuid),
 public.my_group_buy_preview_shipments_v2() to authenticated;
