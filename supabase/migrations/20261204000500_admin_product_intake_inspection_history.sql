create or replace function public.admin_product_intake_workspace_v2()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  return jsonb_build_object(
    'plans',coalesce((
      select jsonb_agg(to_jsonb(q) order by q.title,q.id)
      from (
        select p.id,p.title,coalesce(e.display_name,e.legal_name) as enterprise_name,
          p.committed_quantity,p.approved_points::integer,
          coalesce((select sum(s.received_quantity) from public.enterprise_reward_stock_v2 s
            join public.enterprise_share_receipts r on r.id=s.receipt_id where r.plan_id=p.id),0) as received_quantity
        from public.enterprise_share_plans p join public.enterprises e on e.id=p.enterprise_id
        where p.resource_type='product' and p.status in ('accepted','completed')
          and p.approved_points is not null
          and (p.valid_until is null or p.valid_until >= (now() at time zone 'Asia/Taipei')::date)
        order by p.title,p.id limit 100
      ) q
    ),'[]'::jsonb),
    'receipts',coalesce((
      select jsonb_agg(to_jsonb(q) order by q.verified_at desc,q.id)
      from (
        select r.id,p.title,coalesce(e.display_name,e.legal_name) as enterprise_name,
          r.quantity,s.available_quantity,r.reference_note,r.physical_batch_label,r.physical_expires_on,r.verified_at,l.reward_id as catalog_draft_id,
          coalesce(least(r.physical_expires_on,p.valid_until),'infinity'::date)<(now() at time zone 'Asia/Taipei')::date as expired
        from public.enterprise_share_receipts r
        join public.enterprise_share_plans p on p.id=r.plan_id
        join public.enterprises e on e.id=p.enterprise_id
        join public.enterprise_reward_stock_v2 s on s.receipt_id=r.id
        left join public.enterprise_reward_stock_catalog_v2 l on l.receipt_id=r.id
        where r.kind='physical_stock'
        order by r.verified_at desc,r.id limit 20
      ) q
    ),'[]'::jsonb)
  );
end;
$$;
