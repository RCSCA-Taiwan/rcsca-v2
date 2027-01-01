create function public.admin_product_intake_receipt_page_v4(
  p_plan uuid,p_offset integer,p_receipt uuid,p_from date,p_through date,p_expired boolean
)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  v_rows jsonb;
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_offset is null or p_offset<0 then raise exception 'invalid_product_intake_page'; end if;

  if (p_from is not null and not isfinite(p_from))
    or (p_through is not null and not isfinite(p_through)) or p_from>p_through then
    raise exception 'invalid_product_intake_dates';
  end if;

  select coalesce(jsonb_agg(to_jsonb(q) order by q.verified_at desc,q.id),'[]'::jsonb)
    into v_rows
  from (
        select r.id,p.title,coalesce(e.display_name,e.legal_name) as enterprise_name,p.period_year,p.period_quarter,
          r.quantity,s.available_quantity,r.reference_note,r.physical_batch_label,r.physical_expires_on,r.verified_at,l.reward_id as catalog_draft_id,
          expiry.expired
        from public.enterprise_share_receipts r
        join public.enterprise_share_plans p on p.id=r.plan_id
        join public.enterprises e on e.id=p.enterprise_id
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
        order by r.verified_at desc,r.id offset p_offset limit 21
  ) q;
  return jsonb_build_object('receipts',v_rows-20,'has_more',jsonb_array_length(v_rows)>20);
end;
$$;

revoke all on function public.admin_product_intake_receipt_page_v4(uuid,integer,uuid,date,date,boolean) from public,anon,authenticated,service_role;
grant execute on function public.admin_product_intake_receipt_page_v4(uuid,integer,uuid,date,date,boolean) to authenticated;


create or replace function public.admin_product_intake_receipt_page_v3(p_plan uuid,p_offset integer,p_receipt uuid)
returns jsonb language sql stable security invoker set search_path=''
as $$
  select public.admin_product_intake_receipt_page_v4(p_plan,p_offset,p_receipt,null,null,null)
$$;
