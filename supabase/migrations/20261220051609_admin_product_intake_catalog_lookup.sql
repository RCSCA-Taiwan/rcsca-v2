create function private.admin_product_intake_receipts_v2(
  p_plan uuid,p_offset integer,p_receipt uuid,p_from date,p_through date,p_expired boolean,p_export boolean,p_linked boolean,p_reward uuid
)
returns jsonb language plpgsql stable security invoker set search_path=''
as $$
declare
  v_result jsonb;
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_offset is null or p_offset<0 then raise exception 'invalid_product_intake_page'; end if;

  if (p_from is not null and not isfinite(p_from))
    or (p_through is not null and not isfinite(p_through)) or p_from>p_through then
    raise exception 'invalid_product_intake_dates';
  end if;

  with matched as materialized (
        select r.id,r.plan_id,r.verified_at,r.quantity,s.available_quantity,expiry.expired,l.reward_id as catalog_draft_id
        from public.enterprise_share_receipts r
        join public.enterprise_share_plans p on p.id=r.plan_id
        join public.enterprise_reward_stock_v2 s on s.receipt_id=r.id
        left join public.enterprise_reward_stock_catalog_v2 l on l.receipt_id=r.id
        cross join lateral (
          select coalesce(least(r.physical_expires_on,p.valid_until),'infinity'::date)
            < (now() at time zone 'Asia/Taipei')::date as expired
        ) expiry
        where r.kind='physical_stock' and (p_plan is null or r.plan_id=p_plan)
          and (p_receipt is null or r.id=p_receipt)
          and (p_from is null or r.verified_at >= (p_from::timestamp at time zone 'Asia/Taipei'))
          and (p_through is null or r.verified_at < ((p_through::timestamp + interval '1 day') at time zone 'Asia/Taipei'))
          and (p_expired is null or expiry.expired=p_expired)
          and (p_linked is null or (l.reward_id is not null)=p_linked)
          and (p_reward is null or l.reward_id=p_reward)
  ), visible as (
    select * from matched order by verified_at desc,id
    offset p_offset limit (case when p_export then null else 21 end)
  ), decorated as (
    select v.id,p.title,coalesce(e.display_name,e.legal_name) as enterprise_name,p.period_year,p.period_quarter,
      v.quantity,v.available_quantity,
      case when not p_export then r.reference_note end as reference_note,r.physical_batch_label,r.physical_expires_on,v.verified_at,
      v.catalog_draft_id,v.expired
    from visible v
    join public.enterprise_share_receipts r on r.id=v.id
    join public.enterprise_share_plans p on p.id=v.plan_id
    join public.enterprises e on e.id=p.enterprise_id
  ), page_rows as (
    select coalesce(jsonb_agg(to_jsonb(d) order by d.verified_at desc,d.id),'[]'::jsonb) as rows
    from decorated d
  ), totals as (
    select count(*) as count,coalesce(sum(quantity),0) as received,coalesce(sum(available_quantity),0) as available
    from matched
  )
  select jsonb_build_object(
    'receipts',case when p_export then page_rows.rows else page_rows.rows-20 end,
    'has_more',not p_export and jsonb_array_length(page_rows.rows)>20,
    'totals',to_jsonb(totals)
  ) into v_result
  from page_rows cross join totals;

  return v_result;
end;
$$;

revoke all on function private.admin_product_intake_receipts_v2(uuid,integer,uuid,date,date,boolean,boolean,boolean,uuid)
  from public,anon,authenticated,service_role;



create or replace function private.admin_product_intake_receipts_v2(
  p_plan uuid,p_offset integer,p_receipt uuid,p_from date,p_through date,p_expired boolean,p_export boolean,p_linked boolean
)
returns jsonb language sql stable security invoker set search_path=''
as $$
  select private.admin_product_intake_receipts_v2(p_plan,p_offset,p_receipt,p_from,p_through,p_expired,p_export,p_linked,null)
$$;

create function public.admin_product_intake_receipt_page_v6(
  p_plan uuid,p_offset integer,p_receipt uuid,p_from date,p_through date,p_expired boolean,p_linked boolean,p_reward uuid
)
returns jsonb language sql stable security definer set search_path=''
as $$
  select private.admin_product_intake_receipts_v2(p_plan,p_offset,p_receipt,p_from,p_through,p_expired,false,p_linked,p_reward)
$$;

create function public.admin_product_intake_receipt_export_v4(
  p_plan uuid,p_from date,p_through date,p_expired boolean,p_linked boolean,p_reward uuid
)
returns jsonb language sql stable security definer set search_path=''
as $$
  select private.admin_product_intake_receipts_v2(p_plan,0,null,p_from,p_through,p_expired,true,p_linked,p_reward)->'receipts'
$$;

revoke all on function public.admin_product_intake_receipt_page_v6(uuid,integer,uuid,date,date,boolean,boolean,uuid),
  public.admin_product_intake_receipt_export_v4(uuid,date,date,boolean,boolean,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_product_intake_receipt_page_v6(uuid,integer,uuid,date,date,boolean,boolean,uuid),
  public.admin_product_intake_receipt_export_v4(uuid,date,date,boolean,boolean,uuid) to authenticated;
