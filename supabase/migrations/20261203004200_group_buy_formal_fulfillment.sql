create function private.group_buy_formal_dispatch_queue_v2(p_proposal uuid)
returns table(order_id uuid,quantity integer,recipient_name text,recipient_phone text,method text,
 address text,store_chain text,store_code text,store_name text)
language plpgsql stable security invoker set search_path=''
as $$
declare v_proposal public.group_buy_proposals_v2%rowtype;
begin
 select * into v_proposal from public.group_buy_proposals_v2
 where id=p_proposal and proposer_user_id=auth.uid() and status in ('open','closed');
 if not found then raise exception 'group_buy_formal_order_unavailable'; end if;
 perform private.assert_group_buy_applicant_v2(v_proposal);
 return query
 select o.id,o.quantity,f.recipient_name,f.recipient_phone,f.method,f.address,f.store_chain,f.store_code,f.store_name
 from public.group_buy_v2_orders o join public.group_buy_v2_fulfillment f on f.order_id=o.id
 where o.proposal_id=p_proposal and not o.is_preview and o.status='paid'
   and o.paid_at is not null and o.verified_by is not null and nullif(btrim(o.payment_reference),'') is not null
   and not exists(select 1 from public.group_buy_v2_refunds r where r.order_id=o.id and r.status in ('pending','paid'))
   and not exists(select 1 from public.group_buy_v2_disputes d where d.order_id=o.id and d.status='open')
 order by o.paid_at,o.id limit 100;
end;
$$;

create function private.group_buy_dispatch_formal_order_v2(
 p_order uuid,p_request uuid,p_carrier text,p_tracking text
)
returns text language plpgsql security invoker set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_proposal public.group_buy_proposals_v2%rowtype;
 v_order public.group_buy_v2_orders%rowtype;
 v_fulfillment public.group_buy_v2_fulfillment%rowtype;
 v_carrier text:=btrim(coalesce(p_carrier,''));
 v_tracking text:=btrim(coalesce(p_tracking,''));
 v_status text;
begin
 if p_request is null or length(v_carrier) not between 1 and 80 or length(v_tracking) not between 1 and 120
 then raise exception 'invalid_group_buy_tracking'; end if;
 select p.* into v_proposal from public.group_buy_proposals_v2 p
 join public.group_buy_v2_orders o on o.proposal_id=p.id
 where o.id=p_order and not o.is_preview and p.proposer_user_id=v_actor and p.status in ('open','closed')
 for update of p;
 if not found then raise exception 'group_buy_formal_order_unavailable'; end if;
 perform private.assert_group_buy_applicant_v2(v_proposal);
 select * into strict v_order from public.group_buy_v2_orders where id=p_order for update;
 select * into v_fulfillment from public.group_buy_v2_fulfillment where order_id=p_order for update;
 if not found then raise exception 'group_buy_delivery_details_missing'; end if;

 if exists(select 1 from public.group_buy_v2_order_events where order_id=p_order and request_id=p_request) then
   if (v_fulfillment.carrier,v_fulfillment.tracking_number) is distinct from (v_carrier,v_tracking)
   then raise exception 'group_buy_dispatch_request_mismatch'; end if;
   return public.group_buy_v2_transition(p_order,p_request,v_actor,'dispatch',null,null);
 end if;
 if v_order.status<>'paid' or v_order.paid_at is null or v_order.verified_by is null
   or nullif(btrim(v_order.payment_reference),'') is null
 then raise exception 'group_buy_formal_order_unavailable'; end if;
 if exists(select 1 from public.group_buy_v2_refunds r where r.order_id=p_order and r.status in ('pending','paid'))
   or exists(select 1 from public.group_buy_v2_disputes d where d.order_id=p_order and d.status='open')
 then raise exception 'group_buy_dispatch_requires_review'; end if;
 if v_fulfillment.carrier is not null or v_fulfillment.tracking_number is not null
 then raise exception 'group_buy_tracking_already_recorded'; end if;

 v_status:=public.group_buy_v2_transition(p_order,p_request,v_actor,'dispatch',null,null);
 update public.group_buy_v2_fulfillment set carrier=v_carrier,tracking_number=v_tracking where order_id=p_order;
 return v_status;
end;
$$;

create function private.group_buy_confirm_formal_delivery_v2(p_order uuid,p_request uuid)
returns text language plpgsql security invoker set search_path=''
as $$
declare v_actor uuid:=auth.uid();
begin
 if v_actor is null or p_request is null or not exists(
   select 1 from public.group_buy_v2_orders o join public.group_buy_v2_fulfillment f on f.order_id=o.id
   where o.id=p_order and o.buyer_id=v_actor and not o.is_preview
     and o.shipped_at is not null and f.carrier is not null and f.tracking_number is not null
 ) then raise exception 'group_buy_formal_order_unavailable'; end if;
 return public.group_buy_v2_transition(p_order,p_request,v_actor,'confirm_delivery',null,null);
end;
$$;
revoke all on function private.group_buy_formal_dispatch_queue_v2(uuid),
 private.group_buy_dispatch_formal_order_v2(uuid,uuid,text,text),
 private.group_buy_confirm_formal_delivery_v2(uuid,uuid) from public,anon,authenticated,service_role;
