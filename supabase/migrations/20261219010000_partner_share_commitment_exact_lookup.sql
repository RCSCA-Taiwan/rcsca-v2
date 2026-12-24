create function private.partner_share_workspace_v2(p_plan uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null then raise exception 'login_required'; end if;
  return jsonb_build_object(
    'enterprises',coalesce((
      select jsonb_agg(jsonb_build_object('id',e.id,'name',coalesce(e.display_name,e.legal_name),
        'can_submit',private.partner_offer_member(e.id,true)) order by e.legal_name,e.id)
      from public.enterprises e
      join public.enterprise_users u on u.enterprise_id=e.id and u.user_id=auth.uid()
      where private.partner_offer_member(e.id,false)
    ),'[]'::jsonb),
    'plans',coalesce((
      select jsonb_agg(to_jsonb(q) order by (q.status='needs_info') desc,q.created_at desc,q.id) from (
        select p.id,p.enterprise_id,p.resource_type,p.title,p.period_year,p.period_quarter,p.committed_quantity,p.status,
          p.approved_points,p.points_review_note,p.supplement_request_id,p.created_at,
          case when p.resource_type='product' then
            jsonb_build_object('reference_value_twd',p.reference_value_twd,
              'reference_value_evidence',p.reference_value_evidence,
              'product_evidence',p.product_evidence,'supplement_text',p.supplement_text)
          end as product_details,
          case when p.resource_type='product' and p.status in ('accepted','completed') then
            coalesce((select sum(s.received_quantity)
              from public.enterprise_share_receipts r
              join public.enterprise_reward_stock_v2 s on s.receipt_id=r.id
              where r.plan_id=p.id and r.kind='physical_stock'
                and r.verified_at is not null and r.verified_by is not null),0)
          end as received_quantity,
          case when source.id is not null then
            jsonb_build_object('id',source.id,'period_year',source.period_year,'period_quarter',source.period_quarter)
          end as renewal_source
        from public.enterprise_share_plans p
        join public.enterprise_users u on u.enterprise_id=p.enterprise_id and u.user_id=auth.uid()
        left join public.enterprise_share_plans source
          on source.id=p.renewed_from_plan_id and source.enterprise_id=p.enterprise_id
        where p.resource_type in ('product','service') and private.partner_offer_member(p.enterprise_id,false)
          and (p_plan is null or p.id=p_plan)
        order by (p.status='needs_info') desc,p.created_at desc,p.id limit 50
      ) q
    ),'[]'::jsonb)
  );
end;
$$;

revoke all on function private.partner_share_workspace_v2(uuid) from public,anon,authenticated,service_role;

create or replace function public.partner_service_share_workspace_v2()
returns jsonb language sql stable security definer set search_path=''
as $$
  select private.partner_share_workspace_v2(null)
$$;

create function public.partner_share_commitment_by_id_v2(p_plan uuid)
returns jsonb language sql stable security definer set search_path=''
as $$
  select private.partner_share_workspace_v2(p_plan)->'plans'->0 where p_plan is not null
$$;
revoke all on function public.partner_share_commitment_by_id_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.partner_share_commitment_by_id_v2(uuid) to authenticated;
