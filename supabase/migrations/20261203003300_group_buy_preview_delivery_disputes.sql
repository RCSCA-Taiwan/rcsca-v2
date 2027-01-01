create table private.group_buy_preview_delivery_disputes_v2 (
 order_id uuid primary key references private.group_buy_preview_shipments_v2(order_id),
 category text not null check(category in ('not_received','damaged','wrong_item','other')),
 details text not null check(length(details) between 1 and 1000),
 created_at timestamptz not null default clock_timestamp(),
 outcome text check(outcome in ('upheld','dismissed')),
 resolution text check(length(resolution) between 1 and 1000),
 resolved_by uuid references auth.users(id),
 resolved_at timestamptz,
 check ((outcome is null and resolution is null and resolved_by is null and resolved_at is null)
    or (outcome is not null and resolution is not null and resolved_by is not null and resolved_at is not null))
);
alter table private.group_buy_preview_delivery_disputes_v2 enable row level security;
revoke all on private.group_buy_preview_delivery_disputes_v2 from public,anon,authenticated,service_role;

create function public.member_open_group_buy_preview_dispute_v2(p_order uuid,p_category text,p_details text)
returns void language plpgsql security definer set search_path=''
as $$
declare
 v_details text:=btrim(coalesce(p_details,''));
 v_previous private.group_buy_preview_delivery_disputes_v2%rowtype;
begin
 if p_category is null or p_category not in ('not_received','damaged','wrong_item','other')
   or length(v_details) not between 1 and 1000 then raise exception 'invalid_group_buy_preview_dispute'; end if;
 perform 1 from public.group_buy_v2_orders o
 join private.group_buy_preview_shipments_v2 s on s.order_id=o.id
 where o.id=p_order and o.is_preview and o.buyer_id=auth.uid() for update of o;
 if not found then raise exception 'group_buy_preview_order_unavailable'; end if;

 select * into v_previous from private.group_buy_preview_delivery_disputes_v2 where order_id=p_order;
 if found then
   if (v_previous.category,v_previous.details) is distinct from (p_category,v_details)
     then raise exception 'group_buy_preview_dispute_exists'; end if;
   return;
 end if;

 insert into private.group_buy_preview_delivery_disputes_v2(order_id,category,details)
 values(p_order,p_category,v_details);
 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
 values(auth.uid(),'member','group_buy_preview_dispute_opened','group_buy_order',p_order::text);
end;
$$;

create function public.my_group_buy_preview_disputes_v2()
returns table(order_id uuid,category text,details text,outcome text,resolution text)
language sql stable security definer set search_path=''
as $$
 select d.order_id,d.category,d.details,coalesce(d.outcome,'pending'),d.resolution
 from private.group_buy_preview_delivery_disputes_v2 d
 join public.group_buy_v2_orders o on o.id=d.order_id and o.is_preview
 where o.buyer_id=auth.uid()
 order by d.created_at desc,d.order_id limit 50
$$;

create function public.admin_group_buy_preview_disputes_v2()
returns table(order_id uuid,title text,category text,details text,outcome text,resolution text)
language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_admin('admin')
  or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=auth.uid())
 then raise exception 'admin_required'; end if;
 return query
 select d.order_id,p.title,d.category,d.details,coalesce(d.outcome,'pending'),d.resolution
 from private.group_buy_preview_delivery_disputes_v2 d
 join public.group_buy_v2_orders o on o.id=d.order_id and o.is_preview
 join public.group_buy_proposals_v2 p on p.id=o.proposal_id
 order by (d.outcome is null) desc,d.created_at desc,d.order_id limit 100;
end;
$$;

create function public.admin_resolve_group_buy_preview_dispute_v2(p_order uuid,p_outcome text,p_resolution text)
returns void language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_resolution text:=btrim(coalesce(p_resolution,''));
 v_state private.group_buy_preview_delivery_disputes_v2%rowtype;
begin
 if v_actor is null or not private.is_admin('admin')
  or not exists(select 1 from private.group_buy_checkout_preview_operators_v2 where user_id=v_actor)
 then raise exception 'admin_required'; end if;
 if p_outcome is null or p_outcome not in ('upheld','dismissed') or length(v_resolution) not between 1 and 1000
 then raise exception 'invalid_group_buy_preview_dispute_resolution'; end if;

 select * into v_state from private.group_buy_preview_delivery_disputes_v2 where order_id=p_order for update;
 if not found then raise exception 'group_buy_preview_dispute_unavailable'; end if;
 if v_state.outcome is not null then
   if (v_state.outcome,v_state.resolution) is distinct from (p_outcome,v_resolution)
     then raise exception 'group_buy_preview_dispute_resolved'; end if;
   return;
 end if;

 update private.group_buy_preview_delivery_disputes_v2 set outcome=p_outcome,resolution=v_resolution,
 resolved_by=v_actor,resolved_at=clock_timestamp() where order_id=p_order;
 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
 values(v_actor,'admin','group_buy_preview_dispute_'||p_outcome,'group_buy_order',p_order::text);
end;
$$;

revoke all on function public.member_open_group_buy_preview_dispute_v2(uuid,text,text),
 public.my_group_buy_preview_disputes_v2(),public.admin_group_buy_preview_disputes_v2(),
 public.admin_resolve_group_buy_preview_dispute_v2(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.member_open_group_buy_preview_dispute_v2(uuid,text,text),
 public.my_group_buy_preview_disputes_v2(),public.admin_group_buy_preview_disputes_v2(),
 public.admin_resolve_group_buy_preview_dispute_v2(uuid,text,text) to authenticated;
