create table private.group_buy_preview_refunds_v2 (
 order_id uuid primary key references private.group_buy_preview_delivery_disputes_v2(order_id),
 product_amount numeric(14,2) not null check(product_amount>=0),
 shipping_amount numeric(12,2) not null check(shipping_amount>=0),
 test_reference text not null unique check(test_reference ~ '^TEST-[A-Z0-9-]{1,48}$'),
 recorded_by uuid not null references auth.users(id),
 recorded_at timestamptz not null default clock_timestamp(),
 check (product_amount+shipping_amount>0)
);
alter table private.group_buy_preview_refunds_v2 enable row level security;
revoke all on private.group_buy_preview_refunds_v2 from public,anon,authenticated,service_role;

create function public.admin_record_group_buy_preview_refund_v2(
 p_order uuid,p_product numeric,p_shipping numeric,p_reference text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_product numeric;
 v_shipping numeric;
 v_reference text:=btrim(coalesce(p_reference,''));
 v_existing private.group_buy_preview_refunds_v2%rowtype;
begin
 if v_actor is null or not private.is_admin('admin')
   or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=v_actor)
 then raise exception 'admin_required'; end if;
 if p_product is null or p_shipping is null or p_product<0 or p_shipping<0
   or p_product<>round(p_product,2) or p_shipping<>round(p_shipping,2)
   or p_product+p_shipping<=0 or v_reference !~ '^TEST-[A-Z0-9-]{1,48}$'
 then raise exception 'invalid_group_buy_preview_refund'; end if;

 select o.product_total,o.shipping_fee into v_product,v_shipping
 from public.group_buy_v2_orders o
 join private.group_buy_preview_delivery_disputes_v2 d on d.order_id=o.id and d.outcome='upheld'
 join private.group_buy_preview_paid_orders_v2 verified on verified.order_id=o.id
 where o.id=p_order and o.is_preview for update of o;
 if not found then raise exception 'group_buy_preview_refund_unavailable'; end if;
 if p_product>v_product or p_shipping>v_shipping
 then raise exception 'group_buy_preview_refund_exceeds_payment'; end if;

 select * into v_existing from private.group_buy_preview_refunds_v2 where order_id=p_order;
 if found then
   if (v_existing.product_amount,v_existing.shipping_amount,v_existing.test_reference)
     is distinct from (p_product,p_shipping,v_reference) then raise exception 'group_buy_preview_refund_exists'; end if;
   return;
 end if;
 insert into private.group_buy_preview_refunds_v2(order_id,product_amount,shipping_amount,test_reference,recorded_by)
 values(p_order,p_product,p_shipping,v_reference,v_actor);
 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
 values(v_actor,'admin','group_buy_preview_refund_recorded','group_buy_order',p_order::text);
end;
$$;

create function public.my_group_buy_preview_refunds_v2()
returns table(order_id uuid,product_amount numeric,shipping_amount numeric)
language sql stable security definer set search_path=''
as $$
 select r.order_id,r.product_amount,r.shipping_amount
 from private.group_buy_preview_refunds_v2 r
 join public.group_buy_v2_orders o on o.id=r.order_id and o.is_preview
 where o.buyer_id=auth.uid()
 order by r.recorded_at desc,r.order_id limit 50
$$;

create function public.admin_group_buy_preview_refunds_v2()
returns table(order_id uuid,product_amount numeric,shipping_amount numeric)
language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_admin('admin')
   or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=auth.uid())
 then raise exception 'admin_required'; end if;
 return query
 select r.order_id,r.product_amount,r.shipping_amount
 from private.group_buy_preview_refunds_v2 r
 order by r.recorded_at desc,r.order_id limit 100;
end;
$$;

create function public.admin_group_buy_preview_settlement_v2(p_proposal uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
 v_proposal public.group_buy_proposals_v2%rowtype;
 v_totals record;
 v_fee numeric;
 v_net numeric;
begin
 if auth.uid() is null or not private.is_admin('admin')
   or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=auth.uid())
 then raise exception 'admin_required'; end if;
 select p.* into v_proposal from public.group_buy_proposals_v2 p
 where p.id=p_proposal and p.status='scheduled' and (
   exists(select 1 from private.group_buy_checkout_preview_slots_v2 s where s.proposal_id=p.id)
   or exists(select 1 from public.group_buy_v2_orders o where o.proposal_id=p.id and o.is_preview)
 );
 if not found then raise exception 'group_buy_preview_unavailable'; end if;
 if not coalesce((v_proposal.proposer_category='enterprise_shop' and v_proposal.fee_base_snapshot=2000 and v_proposal.fee_per_order_snapshot=20)
   or (v_proposal.proposer_category='individual_member' and v_proposal.fee_base_snapshot=1000 and v_proposal.fee_per_order_snapshot=0),false)
 then raise exception 'group_buy_fee_policy_unavailable'; end if;

 with items as (
   select o.product_total,o.shipping_fee,coalesce(r.product_amount,0) as product_refund,
     coalesce(r.shipping_amount,0) as shipping_refund,
     (s.received_at is not null or (r.product_amount=o.product_total and r.shipping_amount=o.shipping_fee)) is true as fulfilled,
     d.order_id is not null and (d.outcome is null or (d.outcome='upheld' and r.order_id is null)) as has_hold
   from private.group_buy_preview_paid_orders_v2 match
   join public.group_buy_v2_orders o on o.id=match.order_id
   left join private.group_buy_preview_shipments_v2 s on s.order_id=o.id
   left join private.group_buy_preview_delivery_disputes_v2 d on d.order_id=o.id
   left join private.group_buy_preview_refunds_v2 r on r.order_id=o.id
   where o.proposal_id=p_proposal
 )
 select count(*) as matched_orders,count(*) filter(where fulfilled and not has_hold and product_total>product_refund) as eligible_orders,
   count(*) filter(where not fulfilled or has_hold) as held_orders,
   coalesce(sum(product_total),0) as product_total,coalesce(sum(shipping_fee),0) as shipping_total,
   coalesce(sum(product_refund),0) as product_refund,coalesce(sum(shipping_refund),0) as shipping_refund
 into v_totals from items;

 v_fee:=v_proposal.fee_base_snapshot+v_totals.eligible_orders*v_proposal.fee_per_order_snapshot;
 v_net:=v_totals.product_total-v_totals.product_refund-v_fee;
 return to_jsonb(v_totals)||jsonb_build_object('base_fee',v_proposal.fee_base_snapshot,
   'per_order_fee',v_proposal.fee_per_order_snapshot,'service_fee',v_fee,
   'estimated_product_net',case when v_totals.held_orders=0 and v_totals.matched_orders>0 then v_net end,
   'status',case when v_totals.matched_orders=0 then 'empty' when v_totals.held_orders>0 then 'held'
                 when v_net<0 then 'negative' else 'estimated' end);
end;
$$;

revoke all on function public.admin_record_group_buy_preview_refund_v2(uuid,numeric,numeric,text),
 public.my_group_buy_preview_refunds_v2(),public.admin_group_buy_preview_refunds_v2(),
 public.admin_group_buy_preview_settlement_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_record_group_buy_preview_refund_v2(uuid,numeric,numeric,text),
 public.my_group_buy_preview_refunds_v2(),public.admin_group_buy_preview_refunds_v2(),
 public.admin_group_buy_preview_settlement_v2(uuid) to authenticated;
