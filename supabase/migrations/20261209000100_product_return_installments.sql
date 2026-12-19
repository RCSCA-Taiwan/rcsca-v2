alter table private.enterprise_product_delivery_events_v2
  drop constraint enterprise_product_delivery_events_v2_state_check,
  add constraint enterprise_product_delivery_events_v2_state_check check (
    state in ('delivered','delivery_exception','delivery_resumed','return_received',
      'return_restocked','return_refunded','return_inspected','return_partial',
      'return_installment','return_complete')
    and ((state in ('return_inspected','return_partial'))=(restocked_reservations is not null))
    and ((state='return_partial')=(returned_reservations is not null))
  );

create table private.enterprise_product_return_items_v2 (
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null references private.enterprise_product_delivery_events_v2(id),
  reservation_id uuid not null references public.enterprise_stock_reservations_v2(id),
  batch_source text not null check (batch_source in ('enterprise','member_gift')),
  batch_id uuid not null,
  quantity integer not null check (quantity > 0),
  restocked integer not null check (restocked between 0 and quantity),
  unique(event_id,reservation_id,batch_source,batch_id)
);
create index enterprise_product_return_items_reservation_v2
  on private.enterprise_product_return_items_v2(reservation_id,batch_source,batch_id);
alter table private.enterprise_product_return_items_v2 enable row level security;
revoke all on private.enterprise_product_return_items_v2 from public,anon,authenticated,service_role;
create unique index enterprise_product_installment_refund_v2
  on public.point_transactions(source_type,source_id)
  where source_type='enterprise_product_installment_refund_v2';

create view private.enterprise_product_return_quantities_v2 as
with batches as (
  select a.reservation_id,'enterprise'::text as batch_source,a.receipt_id as batch_id,
    a.quantity,r.physical_batch_label as batch,r.physical_expires_on as expires_on,
    r.verified_at is not null and r.verified_by is not null as verified
  from public.enterprise_stock_allocations_v2 a
  join public.enterprise_share_receipts r on r.id=a.receipt_id
  union all
  select a.reservation_id,'member_gift',a.contribution_id,1,i.received_batch,i.expires_on,
    g.review_status='verified'
  from private.group_buy_reward_allocations_v2 a
  join private.group_buy_reward_inventory_v2 i on i.contribution_id=a.contribution_id
  join public.group_buy_v2_reward_contributions g on g.id=a.contribution_id
)
select l.order_id,r.id as reservation_id,r.reward_id,c.title,b.batch_source,b.batch_id,b.batch,b.expires_on,b.verified,
  b.quantity,
  case when legacy.id is not null then b.quantity else totals.returned end as returned,
  case when legacy.id is not null then
    case when legacy.state='return_restocked' or r.id=any(legacy.restocked_reservations) then b.quantity else 0 end
    else totals.restocked end as restocked
from private.enterprise_product_order_lines_v2 l
join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id
join public.reward_catalog c on c.id=r.reward_id
join batches b on b.reservation_id=r.id
left join lateral (
  select e.id,e.state,e.restocked_reservations
  from private.enterprise_product_delivery_events_v2 e
  where e.order_id=l.order_id and (
    e.state in ('return_inspected','return_restocked','return_refunded')
    or (e.state='return_partial' and r.id=any(e.returned_reservations))
  )
  order by e.id desc limit 1
) legacy on true
cross join lateral (
  select coalesce(sum(i.quantity),0)::integer as returned,coalesce(sum(i.restocked),0)::integer as restocked
  from private.enterprise_product_return_items_v2 i
  where (i.reservation_id,i.batch_source,i.batch_id)=(r.id,b.batch_source,b.batch_id)
) totals;
revoke all on private.enterprise_product_return_quantities_v2 from public,anon,authenticated,service_role;

create function public.admin_product_return_quantities_v2(p_order uuid)
returns table (
  reservation_id uuid,batch_source text,batch_id uuid,title text,batch text,expires_on date,
  quantity integer,returned integer,restocked integer,eligible boolean
)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  return query
    select q.reservation_id,q.batch_source,q.batch_id,q.title,q.batch,q.expires_on,q.quantity,q.returned,q.restocked,
      q.verified and (q.expires_on is null or q.expires_on >= (statement_timestamp() at time zone 'Asia/Taipei')::date)
    from private.enterprise_product_return_quantities_v2 q
    join private.enterprise_product_orders_v2 o on o.id=q.order_id
    where q.order_id=p_order and o.dispatched_at is not null
    order by q.title,q.reservation_id,q.expires_on nulls last,q.batch_source,q.batch_id;
end;
$$;
revoke all on function public.admin_product_return_quantities_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_product_return_quantities_v2(uuid) to authenticated;

create function public.admin_record_product_return_installment_v2(
  p_order uuid,p_operation uuid,p_note text,p_expected_event text,p_items jsonb
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_user uuid;
  v_order private.enterprise_product_orders_v2%rowtype;
  v_previous private.enterprise_product_delivery_events_v2%rowtype;
  v_items jsonb;
  v_note text := btrim(p_note);
  v_event bigint;
  v_item uuid;
  v_row record;
  v_remaining bigint;
  v_today date := (statement_timestamp() at time zone 'Asia/Taipei')::date;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_operation is null or coalesce(length(v_note),0) not between 1 and 500
    or jsonb_typeof(p_items) is distinct from 'array' then raise exception 'invalid_product_return'; end if;
  if jsonb_array_length(p_items) not between 1 and 500 then raise exception 'invalid_product_return_selection'; end if;

  select jsonb_agg(to_jsonb(i) order by i.reservation_id,i.batch_source,i.batch_id) into v_items
  from jsonb_to_recordset(p_items) i(reservation_id uuid,batch_source text,batch_id uuid,quantity integer,restocked integer);
  if exists (
    select 1 from jsonb_to_recordset(v_items) i(reservation_id uuid,batch_source text,batch_id uuid,quantity integer,restocked integer)
    where i.reservation_id is null or i.batch_id is null or i.batch_source is null
      or i.batch_source not in ('enterprise','member_gift')
      or i.quantity is null or i.quantity<1 or i.restocked is null or i.restocked not between 0 and i.quantity
  ) or exists (
    select 1 from jsonb_to_recordset(v_items) i(reservation_id uuid,batch_source text,batch_id uuid)
    group by i.reservation_id,i.batch_source,i.batch_id having count(*)>1
  ) then raise exception 'invalid_product_return_selection'; end if;

  select o.user_id into v_user from private.enterprise_product_orders_v2 o where o.id=p_order;
  if not found then raise exception 'product_order_unavailable'; end if;
  -- Match checkout and existing refund lock order before writing the wallet.
  perform 1 from public.profiles where id=v_user for no key update;
  if not found then raise exception 'product_order_unavailable'; end if;
  select * into strict v_order from private.enterprise_product_orders_v2 o where o.id=p_order for update;
  if v_order.dispatched_at is null or v_order.cancelled_at is not null then raise exception 'product_order_not_dispatched'; end if;

  select * into v_previous from private.enterprise_product_delivery_events_v2 e
  where e.order_id=p_order and e.operation_id=p_operation;
  if found then
    if v_previous.actor_id<>v_actor or v_previous.note<>v_note
      or v_previous.state not in ('return_installment','return_complete')
      or v_items is distinct from (
        select jsonb_agg(jsonb_build_object('reservation_id',i.reservation_id,'batch_source',i.batch_source,
          'batch_id',i.batch_id,'quantity',i.quantity,'restocked',i.restocked)
          order by i.reservation_id,i.batch_source,i.batch_id)
        from private.enterprise_product_return_items_v2 i where i.event_id=v_previous.id
      ) then raise exception 'product_delivery_event_mismatch'; end if;
    return;
  end if;

  select * into v_previous from private.enterprise_product_delivery_events_v2 e
  where e.order_id=p_order order by e.id desc limit 1;
  if v_previous.id::text is distinct from p_expected_event then raise exception 'product_delivery_event_changed'; end if;
  if coalesce(v_previous.state,'') not in ('delivery_exception','return_received','return_partial','return_installment')
    then raise exception 'product_return_not_received'; end if;
  select coalesce(sum(q.quantity-q.returned),0) into v_remaining
  from private.enterprise_product_return_quantities_v2 q where q.order_id=p_order;

  insert into private.enterprise_product_delivery_events_v2(order_id,operation_id,actor_id,state,note)
  values(p_order,p_operation,v_actor,'return_installment',v_note) returning id into v_event;

  -- Checkout also locks catalog rows in reward order. Original allocations remain intact for audit.
  for v_row in
    select i.*,q.reward_id,q.quantity as allocated,q.returned,q.verified,q.expires_on,
      r.quantity as purchased,r.user_id,r.released_at,p.points,p.points_expires_at,p.cancelled_at
    from jsonb_to_recordset(v_items) i(reservation_id uuid,batch_source text,batch_id uuid,quantity integer,restocked integer)
    left join private.enterprise_product_return_quantities_v2 q on q.order_id=p_order
      and (q.reservation_id,q.batch_source,q.batch_id)=(i.reservation_id,i.batch_source,i.batch_id)
    left join public.enterprise_stock_reservations_v2 r on r.id=q.reservation_id
    left join private.enterprise_product_points_v2 p on p.reservation_id=r.id
    order by q.reward_id,i.reservation_id,i.batch_source,i.batch_id
  loop
    if v_row.allocated is null or v_row.quantity>v_row.allocated-v_row.returned then
      raise exception 'invalid_product_return_selection';
    end if;
    if v_row.user_id is distinct from v_user or v_row.released_at is not null
      or v_row.cancelled_at is not null or v_row.points is null or v_row.points % v_row.purchased<>0
      or not exists (select 1 from private.enterprise_product_dispatch_v2 d where d.reservation_id=v_row.reservation_id)
      or not exists (
        select 1 from public.point_transactions t where t.source_type='enterprise_product_spend_v2'
          and t.source_id=v_row.reservation_id and t.user_id=v_user and t.tx_type='spend'
          and t.points=-v_row.points and t.expires_at is not distinct from v_row.points_expires_at
      ) then raise exception 'product_return_ledger_mismatch'; end if;

    if v_row.restocked>0 then
      perform 1 from public.reward_catalog where id=v_row.reward_id for update;
      if not exists (
        select 1 from private.enterprise_product_return_quantities_v2 q
        where q.order_id=p_order and (q.reservation_id,q.batch_source,q.batch_id)=
          (v_row.reservation_id,v_row.batch_source,v_row.batch_id)
          and q.verified and (q.expires_on is null or q.expires_on>=v_today)
      ) then raise exception 'product_return_batch_ineligible'; end if;
      if v_row.batch_source='enterprise' then
        update public.enterprise_reward_stock_v2 set available_quantity=available_quantity+v_row.restocked
        where receipt_id=v_row.batch_id;
      else
        update private.group_buy_reward_allocations_v2 set released_at=clock_timestamp()
        where reservation_id=v_row.reservation_id and contribution_id=v_row.batch_id and released_at is null;
      end if;
      if not found then raise exception 'product_return_ledger_mismatch'; end if;
    end if;

    insert into private.enterprise_product_return_items_v2(event_id,reservation_id,batch_source,batch_id,quantity,restocked)
    values(v_event,v_row.reservation_id,v_row.batch_source,v_row.batch_id,v_row.quantity,v_row.restocked)
    returning id into v_item;
    insert into public.point_transactions(user_id,tx_type,points,source_type,source_id,description,created_by,expires_at)
    values(v_user,'adjust',(v_row.points/v_row.purchased)*v_row.quantity,'enterprise_product_installment_refund_v2',
      v_item,'企業商品退件，退回原效期共享點',v_actor,v_row.points_expires_at);
    v_remaining := v_remaining-v_row.quantity;
  end loop;

  if v_remaining=0 then
    update private.enterprise_product_delivery_events_v2 set state='return_complete' where id=v_event;
  end if;
end;
$$;
revoke all on function public.admin_record_product_return_installment_v2(uuid,uuid,text,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_record_product_return_installment_v2(uuid,uuid,text,text,jsonb) to authenticated;

create function public.member_product_return_quantities_v2(p_order uuid)
returns table (title text,quantity bigint,returned bigint,remaining bigint)
language sql stable security definer set search_path=''
as $$
  select q.title,sum(q.quantity),sum(q.returned),sum(q.quantity-q.returned)
  from private.enterprise_product_return_quantities_v2 q
  join private.enterprise_product_orders_v2 o on o.id=q.order_id
  where q.order_id=p_order and o.user_id=auth.uid() and o.dispatched_at is not null
  group by q.title,q.reservation_id
  order by q.title,q.reservation_id
$$;
revoke all on function public.member_product_return_quantities_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.member_product_return_quantities_v2(uuid) to authenticated;

create or replace function public.member_enterprise_product_order_history_v2()
returns table (
  order_id uuid,title text,quantity bigint,points bigint,fee_ntd integer,
  status text,tracking_reference text,created_at timestamptz,point_refunds jsonb
)
language sql stable security definer set search_path=''
as $$
  select o.order_id,o.title,o.quantity,o.points,o.fee_ntd,o.status,
    o.tracking_reference,o.created_at,coalesce(refund.entries,'[]'::jsonb)
  from public.member_enterprise_product_orders_v2() o
  left join lateral (
    select jsonb_agg(jsonb_build_object('points',r.points,'expires_at',r.expires_at,'items',r.items)
      order by r.expires_at) as entries
    from (
      select sum(i.points) as points,i.expires_at,
        jsonb_agg(jsonb_build_object('title',i.title,'quantity',i.quantity,'points',i.points)
          order by i.title,i.reservation_id) as items
      from (
        select c.title,r.id as reservation_id,t.expires_at,sum(refund.quantity) as quantity,sum(t.points) as points
        from private.enterprise_product_order_lines_v2 l
        join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id and r.user_id=auth.uid()
        join public.reward_catalog c on c.id=r.reward_id
        cross join lateral (
          select r.id as source_id,'enterprise_product_refund_v2'::text as source_type,r.quantity
          union all
          select i.id,'enterprise_product_installment_refund_v2',i.quantity
          from private.enterprise_product_return_items_v2 i
          where i.reservation_id=r.id
        ) refund
        join public.point_transactions t on t.source_id=refund.source_id and t.source_type=refund.source_type
        where l.order_id=o.order_id and t.user_id=auth.uid() and t.tx_type='adjust' and t.points>0
        group by c.title,r.id,t.expires_at
      ) i
      group by i.expires_at
    ) r
  ) refund on o.status in ('cancelled','return_restocked','return_refunded','return_inspected','return_partial',
    'return_installment','return_complete')
  order by o.created_at desc,o.order_id;
$$;

create or replace function public.member_product_delivery_timeline_v2(p_order uuid)
returns table (event_type text, occurred_at timestamptz)
language sql stable security definer set search_path=''
as $$
  select timeline.event_type,timeline.occurred_at
  from private.enterprise_product_orders_v2 o
  cross join lateral (
    select 'dispatched'::text as event_type,o.dispatched_at as occurred_at,0::bigint as sequence,0 as sub_sequence,null::uuid as operation_id
    where o.dispatched_at is not null
    union all
    select case
      when e.state='delivery_exception' and e.actor_id=o.user_id then 'member_issue_reported'
      when e.state='delivery_exception' then 'delivery_exception'
      when e.state='delivery_resumed' then 'delivery_resumed'
      when e.state='delivered' then 'delivered'
      when e.state='return_received' then 'return_received'
      when e.state='return_partial' then 'return_partial'
      when e.state='return_installment' then 'return_installment'
      when e.state='return_complete' then 'return_completed'
      when e.state in ('return_restocked','return_refunded','return_inspected') then 'return_completed'
    end,e.created_at,e.id,0,null::uuid
    from private.enterprise_product_delivery_events_v2 e
    where e.order_id=o.id
    union all
    select 'issue_acknowledged',e.acknowledged_at,e.id,1,null::uuid
    from private.enterprise_product_delivery_events_v2 e
    where e.order_id=o.id and e.acknowledged_at is not null
    union all
    select 'tracking_corrected',c.created_at,0::bigint,2,c.operation_id
    from private.enterprise_product_tracking_corrections_v2 c
    where c.order_id=o.id
  ) timeline
  where o.id=p_order and o.user_id=auth.uid() and timeline.event_type is not null
  order by timeline.occurred_at desc,timeline.sequence desc,timeline.sub_sequence desc,timeline.operation_id
  limit 100;
$$;

create or replace function public.admin_enterprise_product_delivery_page_v2(
  p_filter text,p_lookup text,p_offset integer,p_limit integer
)
returns table (
  reservation_id uuid,title text,quantity bigint,points bigint,status text,tracking_reference text
)
language plpgsql stable security definer set search_path=''
as $$
declare
  v_lookup text := nullif(btrim(p_lookup),'');
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_filter is null or p_filter not in ('all','pending_dispatch','exceptions','unacknowledged','returns')
    or length(v_lookup)>180 then raise exception 'invalid_product_delivery_queue_filter'; end if;

  if p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 101 then
    raise exception 'invalid_product_delivery_queue_page';
  end if;

  return query
  with matching_orders as (
    select o.id,o.tracking_reference,o.created_at,
      case when o.cancelled_at is not null then 'cancelled'
           when o.dispatched_at is null then 'reserved'
           when e.state is null or e.state='delivery_resumed' then 'dispatched'
           else e.state end as order_status,
      e.acknowledged_at
    from private.enterprise_product_orders_v2 o
    left join lateral (
      select d.state,d.acknowledged_at from private.enterprise_product_delivery_events_v2 d
      where d.order_id=o.id order by d.id desc limit 1
    ) e on true
    where (v_lookup is null or o.id::text=lower(v_lookup) or o.tracking_reference=v_lookup
      or exists (select 1 from private.enterprise_product_tracking_corrections_v2 c
        where c.order_id=o.id and c.previous_tracking=v_lookup))
      and exists (select 1 from private.enterprise_product_order_lines_v2 l where l.order_id=o.id)
  ), queue as (
    select m.*,
      case when m.order_status in ('delivery_exception','return_received','return_installment') then 0
           when m.order_status='reserved' then 1 else 2 end as priority
    from matching_orders m
    where p_filter='all'
      or (p_filter='pending_dispatch' and m.order_status='reserved')
      or (p_filter='exceptions' and m.order_status='delivery_exception')
      or (p_filter='unacknowledged' and m.order_status='delivery_exception' and m.acknowledged_at is null)
      or (p_filter='returns' and m.order_status in ('return_received','return_installment'))
    order by priority,m.created_at desc,m.id
    limit p_limit offset p_offset
  )
  select q.id,string_agg(c.title,'、' order by c.title,c.id),sum(r.quantity),sum(p.points),
    q.order_status,q.tracking_reference
  from queue q
  join private.enterprise_product_order_lines_v2 l on l.order_id=q.id
  join private.enterprise_product_points_v2 p on p.reservation_id=l.reservation_id
  join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id
  join public.reward_catalog c on c.id=r.reward_id
  group by q.id,q.order_status,q.tracking_reference,q.priority,q.created_at
  order by q.priority,q.created_at desc,q.id;
end;
$$;
create or replace function public.admin_enterprise_product_delivery_workload_v2()
returns table (pending_dispatch bigint,delivery_exceptions bigint,unacknowledged bigint,pending_returns bigint)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  return query
    select count(*) filter (where o.dispatched_at is null),
      count(*) filter (where o.dispatched_at is not null and e.state='delivery_exception'),
      count(*) filter (where o.dispatched_at is not null and e.state='delivery_exception' and e.acknowledged_at is null),
      count(*) filter (where o.dispatched_at is not null and e.state in ('return_received','return_installment'))
    from private.enterprise_product_orders_v2 o
    left join lateral (
      select d.state,d.acknowledged_at
      from private.enterprise_product_delivery_events_v2 d
      where d.order_id=o.id order by d.id desc limit 1
    ) e on true
    where o.cancelled_at is null
      and exists (select 1 from private.enterprise_product_order_lines_v2 l where l.order_id=o.id);
end;
$$;
