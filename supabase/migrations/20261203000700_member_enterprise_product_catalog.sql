create function public.member_enterprise_product_catalog_v2()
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
  return jsonb_build_object('items',v_items,'delivery_fee_ntd',v_fee);
end;
$$;
revoke all on function public.member_enterprise_product_catalog_v2() from public,anon,authenticated,service_role;
grant execute on function public.member_enterprise_product_catalog_v2() to authenticated;
