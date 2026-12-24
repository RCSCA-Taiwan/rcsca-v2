create function public.admin_product_redemptions_v2()
returns table (
  reservation_id uuid, title text, quantity integer, points integer,
  status text, tracking_reference text
)
language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;

  return query
  select r.id, c.title, r.quantity, p.points,
    case when p.cancelled_at is not null then 'cancelled'
         when d.reservation_id is not null then 'dispatched'
         else 'reserved' end,
    d.tracking_reference
  from private.enterprise_product_points_v2 p
  join public.enterprise_stock_reservations_v2 r on r.id=p.reservation_id
  join public.reward_catalog c on c.id=r.reward_id
  left join private.enterprise_product_dispatch_v2 d on d.reservation_id=r.id
  order by (p.cancelled_at is null and d.reservation_id is null) desc, r.created_at desc, r.id
  limit 100;
end;
$$;

create function public.admin_update_product_redemption_v2(
  p_reservation uuid, p_action text, p_tracking text default null
)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_user uuid;
  v_cancelled_at timestamptz;
begin
  if v_actor is null or not private.is_admin('admin') then
    raise exception 'admin_required';
  end if;

  if p_action='dispatch' then
    perform private.dispatch_enterprise_product_v2(p_reservation,p_tracking);
    return;
  end if;
  if p_action is distinct from 'cancel' or p_tracking is not null then
    raise exception 'invalid_product_redemption_action';
  end if;

  select user_id into v_user
  from public.enterprise_stock_reservations_v2 where id=p_reservation;
  if not found then raise exception 'product_redemption_unavailable'; end if;

  -- Check retry state after acquiring the same lock as dispatch and refund.
  perform 1 from public.profiles where id=v_user for no key update;
  select cancelled_at into v_cancelled_at
  from private.enterprise_product_points_v2 where reservation_id=p_reservation;
  if not found then raise exception 'product_redemption_unavailable'; end if;

  perform private.cancel_enterprise_product_with_points_v2(v_user,p_reservation);
  if v_cancelled_at is null then
    insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
    values(v_actor,'admin','physical_stock_cancelled_v2','enterprise_stock_reservation',p_reservation::text);
  end if;
end;
$$;

revoke all on function public.admin_product_redemptions_v2(),
  public.admin_update_product_redemption_v2(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_product_redemptions_v2(),
  public.admin_update_product_redemption_v2(uuid,text,text) to authenticated;
