alter table private.enterprise_product_delivery_policy_v2
  add column checkout_preview_enabled boolean not null default false;

create table private.enterprise_product_checkout_preview_v2 (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table private.enterprise_product_checkout_preview_v2 enable row level security;
revoke all on private.enterprise_product_checkout_preview_v2 from public,anon,authenticated,service_role;

create function private.enterprise_product_checkout_allowed_v2(p_user uuid)
returns boolean language sql stable security invoker set search_path=''
as $$
  select exists(select 1 from private.enterprise_product_delivery_policy_v2
    where singleton and checkout_preview_enabled and fee_ntd=0)
    and exists(select 1 from private.enterprise_product_checkout_preview_v2 where user_id=p_user)
$$;
revoke all on function private.enterprise_product_checkout_allowed_v2(uuid)
  from public,anon,authenticated,service_role;

create or replace function public.member_enterprise_product_catalog_v2()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  v_user uuid := auth.uid();
  v_fee integer;
  v_items jsonb;
begin
  if v_user is null or not exists(select 1 from public.profiles where id=v_user and is_active)
    or (private.member_points_wallet(v_user)->>'status') is distinct from 'active_cycle'
  then raise exception 'active_member_required'; end if;

  select fee_ntd into v_fee from private.enterprise_product_delivery_policy_v2 where singleton;
  select coalesce(jsonb_agg(to_jsonb(i) order by i.title,i.reward_id),'[]'::jsonb)
    into v_items from private.enterprise_product_catalog_items_v2() i;
  return jsonb_build_object('items',v_items,'delivery_fee_ntd',v_fee,
    'checkout_enabled',private.enterprise_product_checkout_allowed_v2(v_user));
end;
$$;
create function public.member_checkout_enterprise_products_v2(
  p_request uuid,p_items jsonb,p_recipient text,p_phone text,p_address text,p_quoted_fee_ntd integer
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'product_checkout_closed'; end if;

  -- Keep lock order consistent with delivery checkout.
  perform 1 from public.profiles where id=v_user and is_active for no key update;
  if not found then raise exception 'active_member_required'; end if;
  perform 1 from private.enterprise_product_delivery_policy_v2
    where singleton and checkout_preview_enabled and fee_ntd=0 for share;
  if not found then raise exception 'product_checkout_closed'; end if;
  perform 1 from private.enterprise_product_checkout_preview_v2 where user_id=v_user for share;
  if not found then raise exception 'product_checkout_closed'; end if;

  if (private.member_points_wallet(v_user)->>'status') is distinct from 'active_cycle'
  then raise exception 'active_member_required'; end if;
  return private.checkout_enterprise_product_delivery_v2(
    p_request,p_items,p_recipient,p_phone,p_address,p_quoted_fee_ntd);
end;
$$;
revoke all on function public.member_checkout_enterprise_products_v2(uuid,jsonb,text,text,text,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.member_checkout_enterprise_products_v2(uuid,jsonb,text,text,text,integer)
  to authenticated;
