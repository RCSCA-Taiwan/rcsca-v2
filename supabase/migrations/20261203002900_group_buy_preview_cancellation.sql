create function public.member_cancel_group_buy_preview_order_v2(p_order uuid)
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
 if v_order.status in ('cancelled','expired') then return v_order.status; end if;
 if v_order.status<>'reserved' then raise exception 'group_buy_preview_order_unavailable'; end if;

 return public.group_buy_v2_transition(p_order,p_order,v_actor,
   case when v_order.expires_at<=clock_timestamp() then 'expire' else 'cancel' end,null,null);
end;
$$;

create function public.admin_group_buy_preview_inventory_v2()
returns table (proposal_id uuid,reserved bigint,cancelled bigint,expired bigint,needs_expiry bigint)
language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_admin('admin')
   or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=auth.uid())
 then raise exception 'admin_required'; end if;
 return query
 select p.id,
   coalesce(sum(o.quantity) filter (where o.status='reserved' and o.expires_at>now()),0),
   coalesce(sum(o.quantity) filter (where o.status='cancelled'),0),
   coalesce(sum(o.quantity) filter (where o.status='expired' or (o.status='reserved' and o.expires_at<=now())),0),
   coalesce(sum(o.quantity) filter (where o.status='reserved' and o.expires_at<=now()),0)
 from public.group_buy_proposals_v2 p
 left join public.group_buy_v2_orders o on o.proposal_id=p.id and o.is_preview
 left join private.group_buy_checkout_preview_slots_v2 s on s.proposal_id=p.id
 where s.proposal_id is not null or o.id is not null
 group by p.id
 order by p.created_at desc,p.id
 limit 100;
end;
$$;

create function public.admin_expire_group_buy_preview_orders_v2(p_proposal uuid)
returns integer language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_order uuid;
 v_count integer:=0;
begin
 if v_actor is null or not private.is_admin('admin')
   or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=v_actor)
 then raise exception 'admin_required'; end if;
 perform 1 from public.group_buy_proposals_v2 where id=p_proposal for update;
 if not found then raise exception 'group_buy_preview_unavailable'; end if;
 for v_order in
   select id from public.group_buy_v2_orders
   where proposal_id=p_proposal and is_preview and status='reserved' and expires_at<=statement_timestamp()
   order by expires_at,id limit 100
 loop
   perform public.group_buy_v2_transition(v_order,v_order,v_actor,'expire',null,null);
   v_count:=v_count+1;
 end loop;
 return v_count;
end;
$$;
revoke all on function public.member_cancel_group_buy_preview_order_v2(uuid),
 public.admin_group_buy_preview_inventory_v2(),public.admin_expire_group_buy_preview_orders_v2(uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.member_cancel_group_buy_preview_order_v2(uuid),
 public.admin_group_buy_preview_inventory_v2(),public.admin_expire_group_buy_preview_orders_v2(uuid)
 to authenticated;
