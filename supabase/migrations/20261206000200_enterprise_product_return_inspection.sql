alter table private.enterprise_product_delivery_events_v2
  drop constraint enterprise_product_delivery_events_v2_state_check,
  add constraint enterprise_product_delivery_events_v2_state_check
    check (state in ('delivery_exception','delivery_resumed','return_received','return_restocked','return_refunded'));

create function public.admin_complete_product_return_v2(
  p_order uuid,p_operation uuid,p_restock boolean,p_note text,p_expected_event text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_user uuid;
  v_order private.enterprise_product_orders_v2%rowtype;
  v_event private.enterprise_product_delivery_events_v2%rowtype;
  v_state text := case when p_restock then 'return_restocked' else 'return_refunded' end;
  v_note text := btrim(p_note);
  v_line record;
  v_has_lines boolean := false;
  v_today date := (statement_timestamp() at time zone 'Asia/Taipei')::date;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_operation is null or p_restock is null or coalesce(length(v_note),0) not between 1 and 500 then
    raise exception 'invalid_product_return';
  end if;

  select user_id into v_user from private.enterprise_product_orders_v2 where id=p_order;
  if not found then raise exception 'product_order_unavailable'; end if;
  -- Match checkout and fulfillment lock order before modifying the wallet.
  perform 1 from public.profiles where id=v_user for no key update;
  if not found then raise exception 'product_order_unavailable'; end if;
  select * into strict v_order from private.enterprise_product_orders_v2 where id=p_order for update;
  if v_order.dispatched_at is null then raise exception 'product_order_not_dispatched'; end if;

  select * into v_event from private.enterprise_product_delivery_events_v2
  where order_id=p_order and operation_id=p_operation;
  if found then
    if (v_event.actor_id,v_event.state,v_event.note) is distinct from (v_actor,v_state,v_note) then
      raise exception 'product_delivery_event_mismatch';
    end if;
    return;
  end if;
  select * into v_event from private.enterprise_product_delivery_events_v2
  where order_id=p_order order by id desc limit 1;
  if v_event.id::text is distinct from p_expected_event then raise exception 'product_delivery_event_changed'; end if;
  if v_event.state is distinct from 'return_received' then raise exception 'product_return_not_received'; end if;

  for v_line in
    select r.id,r.reward_id,r.user_id,r.released_at,p.points,p.points_expires_at,p.cancelled_at
    from private.enterprise_product_order_lines_v2 l
    join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id
    join private.enterprise_product_points_v2 p on p.reservation_id=r.id
    where l.order_id=p_order order by r.reward_id,r.id
  loop
    v_has_lines := true;
    if v_line.user_id is distinct from v_user or v_line.released_at is not null or v_line.cancelled_at is not null
      or not exists (select 1 from private.enterprise_product_dispatch_v2 d where d.reservation_id=v_line.id)
      or not exists (
        select 1 from public.point_transactions t
        where t.source_type='enterprise_product_spend_v2' and t.source_id=v_line.id and t.user_id=v_user
          and t.tx_type='spend' and t.points=-v_line.points and t.expires_at=v_line.points_expires_at
      ) then raise exception 'product_return_ledger_mismatch'; end if;

    if p_restock then
      -- Serialize with changes to the catalog and gift inventory before releasing the original allocations.
      perform 1 from public.reward_catalog where id=v_line.reward_id for update;
      if exists (
        select 1 from public.enterprise_stock_allocations_v2 a
        join public.enterprise_share_receipts r on r.id=a.receipt_id
        where a.reservation_id=v_line.id and (
          r.verified_at is null or r.verified_by is null or r.physical_expires_on<v_today
        )
      ) or exists (
        select 1 from private.group_buy_reward_allocations_v2 a
        join private.group_buy_reward_inventory_v2 i on i.contribution_id=a.contribution_id
        join public.group_buy_v2_reward_contributions g on g.id=i.contribution_id
        where a.reservation_id=v_line.id and (
          g.review_status is distinct from 'verified' or i.expires_on<v_today
        )
      ) then raise exception 'product_return_batch_ineligible'; end if;
      perform public.enterprise_stock_release_v2(v_line.id);
    end if;

    insert into public.point_transactions(user_id,tx_type,points,source_type,source_id,description,created_by,expires_at)
    values(v_user,'adjust',v_line.points,'enterprise_product_refund_v2',v_line.id,
      '企業商品退件結案，退回原效期共享點',v_actor,v_line.points_expires_at);
  end loop;
  if not v_has_lines then raise exception 'product_order_unavailable'; end if;

  insert into private.enterprise_product_delivery_events_v2(order_id,operation_id,actor_id,state,note)
  values(p_order,p_operation,v_actor,v_state,v_note);
end;
$$;
revoke all on function public.admin_complete_product_return_v2(uuid,uuid,boolean,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_complete_product_return_v2(uuid,uuid,boolean,text,text) to authenticated;
