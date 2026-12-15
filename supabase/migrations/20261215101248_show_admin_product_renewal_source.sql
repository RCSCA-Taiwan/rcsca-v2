create or replace function public.admin_service_share_plan_queue_v2(p_enterprise_search text default '')
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;

  return jsonb_build_object(
    'enterprises',coalesce((
      select jsonb_agg(to_jsonb(e)) from (
        select ent.id,coalesce(ent.display_name,ent.legal_name) as name
        from public.enterprises ent
        where ent.status='approved'
          and strpos(lower(coalesce(ent.display_name,ent.legal_name)||' '||ent.legal_name||' '||ent.tax_id),
                     lower(btrim(coalesce(p_enterprise_search,''))))>0
        order by name,ent.id limit 50
      ) e
    ),'[]'::jsonb),
    'plans',coalesce((
      select jsonb_agg(to_jsonb(q)) from (
        select p.id,p.resource_type,p.title,p.description,p.specification,p.period_year,p.period_quarter,p.committed_quantity,
          coalesce(e.display_name,e.legal_name) as enterprise_name,
          p.reference_value_twd,p.reference_value_evidence,p.supplement_text,p.product_evidence,p.updated_at,s.policy_id,s.points_per_twd,
          s.rounding_increment,s.suggested_points,
          case when source.id is not null then jsonb_build_object(
            'period_year',source.period_year,'period_quarter',source.period_quarter,
            'committed_quantity',source.committed_quantity,'approved_points',source.approved_points
          ) end as renewal_source
        from public.enterprise_share_plans p
        join public.enterprises e on e.id=p.enterprise_id
        left join public.enterprise_share_plans source
          on source.id=p.renewed_from_plan_id and source.enterprise_id=p.enterprise_id
        left join lateral private.service_share_point_suggestion_v2(p.reference_value_twd) s on true
        where p.resource_type in ('product','service') and p.status='proposed'
        order by p.created_at desc,p.id limit 50
      ) q
    ),'[]'::jsonb)
  );
end;
$$;
