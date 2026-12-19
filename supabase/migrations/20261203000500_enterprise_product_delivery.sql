create table private.enterprise_product_delivery_policy_v2 (
  singleton boolean primary key default true check (singleton),
  fee_ntd integer not null check (fee_ntd>=0)
);
create table private.enterprise_product_delivery_v2 (
  order_id uuid primary key references private.enterprise_product_orders_v2(id),
  recipient text not null check (length(recipient) between 1 and 80),
  phone text not null check (length(phone) between 8 and 24),
  address text not null check (length(address) between 1 and 300),
  fee_ntd integer not null check (fee_ntd>=0)
);
alter table private.enterprise_product_delivery_policy_v2 enable row level security;
alter table private.enterprise_product_delivery_v2 enable row level security;
revoke all on private.enterprise_product_delivery_policy_v2,private.enterprise_product_delivery_v2
  from public,anon,authenticated,service_role;

create function private.checkout_enterprise_product_delivery_v2(
  p_request uuid,p_items jsonb,p_recipient text,p_phone text,p_address text,p_quoted_fee_ntd integer
)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
  v_user uuid := auth.uid();
  v_order uuid;
  v_delivery private.enterprise_product_delivery_v2%rowtype;
  v_recipient text := btrim(coalesce(p_recipient,''));
  v_phone text := btrim(coalesce(p_phone,''));
  v_address text := btrim(coalesce(p_address,''));
  v_fee integer;
begin
  if v_user is null then raise exception 'active_member_required'; end if;
  if length(v_recipient) not between 1 and 80
    or length(v_address) not between 1 and 300
    or length(v_phone) not between 8 and 24
    or v_phone !~ '^[+0-9() -]+$'
    or length(regexp_replace(v_phone,'[^0-9]','','g')) not between 8 and 15
    or p_quoted_fee_ntd is null or p_quoted_fee_ntd<0
  then raise exception 'invalid_product_delivery'; end if;

  perform 1 from public.profiles where id=v_user and is_active for no key update;
  if not found then raise exception 'active_member_required'; end if;

  select id into v_order from private.enterprise_product_orders_v2
    where user_id=v_user and request_id=p_request;
  if found then
    select * into v_delivery from private.enterprise_product_delivery_v2 where order_id=v_order;
    if not found or v_delivery.recipient<>v_recipient or v_delivery.phone<>v_phone
      or v_delivery.address<>v_address or v_delivery.fee_ntd<>p_quoted_fee_ntd
    then raise exception 'product_order_request_mismatch'; end if;
    return private.reserve_enterprise_product_order_v2(v_user,p_request,p_items);
  end if;

  select fee_ntd into v_fee from private.enterprise_product_delivery_policy_v2 where singleton for share;
  if not found then raise exception 'product_delivery_unavailable'; end if;
  if v_fee<>p_quoted_fee_ntd then raise exception 'product_delivery_fee_changed'; end if;

  v_order:=private.reserve_enterprise_product_order_v2(v_user,p_request,p_items);
  insert into private.enterprise_product_delivery_v2(order_id,recipient,phone,address,fee_ntd)
    values(v_order,v_recipient,v_phone,v_address,v_fee);
  return v_order;
end;
$$;

revoke all on function private.checkout_enterprise_product_delivery_v2(uuid,jsonb,text,text,text,integer)
  from public,anon,authenticated,service_role;
