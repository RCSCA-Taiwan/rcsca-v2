alter table private.enterprise_product_delivery_events_v2
  add column acknowledged_at timestamptz,
  add column acknowledged_by uuid references auth.users(id),
  add constraint product_delivery_acknowledgement_fields check (
    (acknowledged_at is null and acknowledged_by is null)
    or (state='delivery_exception' and acknowledged_at is not null and acknowledged_by is not null)
  );

create function public.admin_acknowledge_product_delivery_issue_v2(p_order uuid,p_event text)
returns timestamptz language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_event private.enterprise_product_delivery_events_v2%rowtype;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  perform 1 from private.enterprise_product_orders_v2 where id=p_order for update;
  select * into v_event from private.enterprise_product_delivery_events_v2
    where order_id=p_order order by id desc limit 1;
  if not found or v_event.id::text is distinct from p_event or v_event.state<>'delivery_exception' then
    raise exception 'product_delivery_event_changed';
  end if;
  if v_event.acknowledged_at is not null then return v_event.acknowledged_at; end if;

  update private.enterprise_product_delivery_events_v2
  set acknowledged_at=clock_timestamp(),acknowledged_by=v_actor
  where id=v_event.id returning acknowledged_at into v_event.acknowledged_at;
  return v_event.acknowledged_at;
end;
$$;
revoke all on function public.admin_acknowledge_product_delivery_issue_v2(uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_acknowledge_product_delivery_issue_v2(uuid,text) to authenticated;

create function public.admin_product_delivery_history_v2(p_order uuid)
returns table (id text,state text,note text,created_at timestamptz,acknowledged_at timestamptz)
language sql stable security definer set search_path=''
as $$
  select h.id,h.state,h.note,h.created_at,e.acknowledged_at
  from public.admin_product_delivery_events_v2(p_order) h
  join private.enterprise_product_delivery_events_v2 e on e.id=h.id::bigint
  order by e.id desc;
$$;
revoke all on function public.admin_product_delivery_history_v2(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_product_delivery_history_v2(uuid) to authenticated;

create or replace function public.member_product_delivery_timeline_v2(p_order uuid)
returns table (event_type text, occurred_at timestamptz)
language sql stable security definer set search_path=''
as $$
  select timeline.event_type,timeline.occurred_at
  from private.enterprise_product_orders_v2 o
  cross join lateral (
    select 'dispatched'::text as event_type,o.dispatched_at as occurred_at,0::bigint as sequence,0 as sub_sequence
    where o.dispatched_at is not null
    union all
    select case
      when e.state='delivery_exception' and e.actor_id=o.user_id then 'member_issue_reported'
      when e.state='delivery_exception' then 'delivery_exception'
      when e.state='delivery_resumed' then 'delivery_resumed'
      when e.state='delivered' then 'delivered'
      when e.state='return_received' then 'return_received'
      when e.state='return_partial' then 'return_partial'
      when e.state in ('return_restocked','return_refunded','return_inspected') then 'return_completed'
    end,e.created_at,e.id,0
    from private.enterprise_product_delivery_events_v2 e
    where e.order_id=o.id
    union all
    select 'issue_acknowledged',e.acknowledged_at,e.id,1
    from private.enterprise_product_delivery_events_v2 e
    where e.order_id=o.id and e.acknowledged_at is not null
  ) timeline
  where o.id=p_order and o.user_id=auth.uid() and timeline.event_type is not null
  order by timeline.sequence desc,timeline.sub_sequence desc
  limit 100;
$$;
