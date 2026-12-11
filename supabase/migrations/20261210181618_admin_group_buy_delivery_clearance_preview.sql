create table private.group_buy_delivery_clearance_preview_orders_v2 (
  order_id uuid primary key references public.group_buy_v2_orders(id)
);
alter table private.group_buy_delivery_clearance_preview_orders_v2 enable row level security;
revoke all on private.group_buy_delivery_clearance_preview_orders_v2 from public,anon,authenticated,service_role;

create function public.admin_group_buy_delivery_clearance_preview_orders_v2(p_proposal uuid)
returns uuid[] language plpgsql stable security definer set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_clearance_staff_required'; end if;

  return coalesce((
    select array_agg(o.id order by o.id)
    from private.group_buy_delivery_clearance_preview_orders_v2 g
    join public.group_buy_v2_orders o on o.id=g.order_id
    where o.proposal_id=p_proposal and not o.is_preview and o.status='delivered'
      and o.delivered_at<=statement_timestamp() and o.dispute_window_closed_at is null
  ),array[]::uuid[]);
end;
$$;

create function public.admin_record_group_buy_delivery_clearance_preview_v2(
  p_order uuid,p_request uuid,p_evidence text,p_confirmed boolean
)
returns timestamptz language plpgsql security definer set search_path=''
as $$
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_clearance_staff_required'; end if;
  if p_confirmed is distinct from true then raise exception 'group_buy_clearance_confirmation_required'; end if;

  perform 1 from private.group_buy_delivery_clearance_preview_orders_v2 where order_id=p_order for share;
  if not found then raise exception 'group_buy_delivery_clearance_preview_closed'; end if;

  return private.group_buy_record_delivery_clearance_v2(p_order,p_request,p_evidence);
end;
$$;

revoke all on function public.admin_group_buy_delivery_clearance_preview_orders_v2(uuid),
  public.admin_record_group_buy_delivery_clearance_preview_v2(uuid,uuid,text,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_delivery_clearance_preview_orders_v2(uuid),
  public.admin_record_group_buy_delivery_clearance_preview_v2(uuid,uuid,text,boolean) to authenticated;
