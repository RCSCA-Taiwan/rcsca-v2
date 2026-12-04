create table private.enterprise_product_dispatch_v2 (
  reservation_id uuid primary key references private.enterprise_product_points_v2(reservation_id),
  dispatched_at timestamptz not null default clock_timestamp(),
  dispatched_by uuid not null references public.profiles(id),
  tracking_reference text not null check(length(tracking_reference) between 1 and 180)
);
alter table private.enterprise_product_dispatch_v2 enable row level security;
revoke all on private.enterprise_product_dispatch_v2 from public,anon,authenticated,service_role;

create function private.dispatch_enterprise_product_v2(p_reservation uuid,p_tracking text)
returns void language plpgsql security invoker set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_user uuid;
  v_tracking text := btrim(coalesce(p_tracking,''));
  v_previous text;
  v_today date := (statement_timestamp() at time zone 'Asia/Taipei')::date;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if length(v_tracking) not between 1 and 180 then raise exception 'invalid_product_tracking'; end if;

  select user_id into v_user from public.enterprise_stock_reservations_v2 where id=p_reservation;
  if not found then raise exception 'product_redemption_unavailable'; end if;
  -- Same serialization point as cancellation and wallet mutations.
  perform 1 from public.profiles where id=v_user for no key update;
  if not found then raise exception 'product_redemption_unavailable'; end if;

  select tracking_reference into v_previous from private.enterprise_product_dispatch_v2
    where reservation_id=p_reservation;
  if found then
    if v_previous<>v_tracking then raise exception 'product_dispatch_request_mismatch'; end if;
    return;
  end if;

  if not exists (
    select 1 from private.enterprise_product_points_v2 p
    join public.enterprise_stock_reservations_v2 r on r.id=p.reservation_id
    where r.id=p_reservation and r.released_at is null and p.cancelled_at is null
      and r.quantity=(select sum(a.quantity) from public.enterprise_stock_allocations_v2 a where a.reservation_id=r.id)
  ) then raise exception 'product_redemption_unavailable'; end if;
  if exists (
    select 1 from public.enterprise_stock_allocations_v2 a
    join public.enterprise_share_receipts r on r.id=a.receipt_id
    where a.reservation_id=p_reservation and r.physical_expires_on<v_today
  ) then raise exception 'product_batch_expired'; end if;

  insert into private.enterprise_product_dispatch_v2(reservation_id,dispatched_by,tracking_reference)
  values(p_reservation,v_actor,v_tracking);
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'admin','physical_stock_dispatched_v2','enterprise_stock_reservation',p_reservation::text);
end;
$$;
revoke all on function private.dispatch_enterprise_product_v2(uuid,text)
  from public,anon,authenticated,service_role;

create or replace function private.cancel_enterprise_product_with_points_v2(p_user uuid,p_reservation uuid)
returns void language plpgsql security invoker set search_path=''
as $$
declare
  v_points private.enterprise_product_points_v2%rowtype;
begin
  perform 1 from public.profiles where id=p_user for no key update;
  if not found then raise exception 'product_redemption_unavailable'; end if;
  select p.* into v_points
  from private.enterprise_product_points_v2 p join public.enterprise_stock_reservations_v2 r on r.id=p.reservation_id
  where p.reservation_id=p_reservation and r.user_id=p_user for update of p;
  if not found then raise exception 'product_redemption_unavailable'; end if;
  if v_points.cancelled_at is not null then return; end if;
  if exists(select 1 from private.enterprise_product_dispatch_v2 where reservation_id=p_reservation)
  then raise exception 'product_already_dispatched'; end if;

  if not exists (
    select 1 from public.point_transactions
    where source_type='enterprise_product_spend_v2' and source_id=p_reservation and user_id=p_user
      and tx_type='spend' and points=-v_points.points and expires_at=v_points.points_expires_at
  ) then raise exception 'product_spend_mismatch'; end if;

  perform public.enterprise_stock_release_v2(p_reservation);
  insert into public.point_transactions(user_id,tx_type,points,source_type,source_id,description,created_by,expires_at)
  values(p_user,'adjust',v_points.points,'enterprise_product_refund_v2',p_reservation,'取消企業商品兌換，退回原效期共享點',p_user,v_points.points_expires_at);
  update private.enterprise_product_points_v2 set cancelled_at=clock_timestamp() where reservation_id=p_reservation;
end;
$$;
