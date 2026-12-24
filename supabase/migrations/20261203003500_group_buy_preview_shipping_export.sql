create function private.group_buy_preview_dispatch_rows_v2(p_proposal uuid,p_pending_only boolean)
returns table(order_id uuid,title text,quantity integer,method text,recipient_name text,recipient_phone text,
 address text,store_chain text,store_code text,store_name text,carrier text,test_tracking text,received boolean)
language sql stable security invoker set search_path=''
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
   and (p_proposal is null or p.id=p_proposal)
   and (not p_pending_only or s.order_id is null)
   and ((p.proposer_category='individual_member' and (private.member_points_wallet(auth.uid())->>'status')='active_cycle')
     or (p.proposer_category='enterprise_shop' and exists (
       select 1 from public.enterprises e join public.enterprise_users u on u.enterprise_id=e.id
       where e.id=p.enterprise_id and e.status='approved' and u.user_id=auth.uid() and u.role in ('admin','editor')
     )))
   and (s.order_id is not null or (o.status='reserved' and o.expires_at>now()))
 order by (s.order_id is null) desc,base.created_at desc,o.order_id limit 100
$$;

revoke all on function private.group_buy_preview_dispatch_rows_v2(uuid,boolean)
 from public,anon,authenticated,service_role;

create or replace function public.my_group_buy_preview_dispatch_queue_v2()
returns table(order_id uuid,title text,quantity integer,method text,recipient_name text,recipient_phone text,
 address text,store_chain text,store_code text,store_name text,carrier text,test_tracking text,received boolean)
language sql stable security definer set search_path=''
as $$
 select * from private.group_buy_preview_dispatch_rows_v2(null,false)
$$;

create function public.my_group_buy_preview_dispatch_export_v2(p_proposal uuid)
returns table(order_id uuid,title text,quantity integer,method text,recipient_name text,recipient_phone text,
 address text,store_chain text,store_code text,store_name text)
language sql stable security definer set search_path=''
as $$
 select q.order_id,q.title,q.quantity,q.method,q.recipient_name,q.recipient_phone,
   q.address,q.store_chain,q.store_code,q.store_name
 from private.group_buy_preview_dispatch_rows_v2(p_proposal,true) q
 where p_proposal is not null
$$;
revoke all on function public.my_group_buy_preview_dispatch_export_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.my_group_buy_preview_dispatch_export_v2(uuid) to authenticated;
