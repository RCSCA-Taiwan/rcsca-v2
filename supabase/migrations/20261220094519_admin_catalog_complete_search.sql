create function public.admin_search_enterprise_product_catalog_v2(p_search text,p_reward uuid)
returns jsonb language sql stable security invoker set search_path=''
as $$
  with criteria as (
    select lower(btrim(coalesce(p_search,''))) as term
  )
  select coalesce(jsonb_agg(to_jsonb(item) order by item.title,item.reward_id),'[]'::jsonb)
  from public.admin_preview_enterprise_product_catalog_v2() item
  cross join criteria
  where (p_reward is null or item.reward_id=p_reward)
    and (criteria.term='' or strpos(lower(item.title),criteria.term)>0
      or item.reward_id::text=criteria.term)
$$;

revoke all on function public.admin_search_enterprise_product_catalog_v2(text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_search_enterprise_product_catalog_v2(text,uuid) to authenticated;
