alter table public.enterprise_share_plans
  add column product_evidence text;
alter table private.service_share_supplement_history_v2
  add column product_evidence text;

create function public.partner_resubmit_product_share_v2(
  p_plan uuid, p_request uuid, p_operation uuid, p_content text, p_photos text[], p_evidence text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_evidence text := nullif(btrim(p_evidence), '');
  v_previous text;
  v_retry boolean;
begin
  perform 1 from public.enterprise_share_plans p
    where p.id=p_plan and p.resource_type='product'
      and private.partner_offer_member(p.enterprise_id,true) for update;
  if not found then raise exception 'enterprise_editor_required'; end if;
  if length(v_evidence)>2000 then raise exception 'invalid_product_share_evidence'; end if;

  select h.product_evidence into v_previous
    from private.service_share_supplement_history_v2 h
    where h.id=p_operation and h.plan_id=p_plan;
  v_retry := found;

  perform public.partner_resubmit_service_share_with_photos_v2(
    p_plan,p_request,p_operation,p_content,p_photos
  );
  if v_retry then
    if v_previous is distinct from v_evidence then
      raise exception 'product_share_evidence_mismatch';
    end if;
  elsif v_evidence is not null then
    update private.service_share_supplement_history_v2
      set product_evidence=v_evidence where id=p_operation and plan_id=p_plan;
    update public.enterprise_share_plans
      set product_evidence=v_evidence where id=p_plan;
  end if;

  return p_operation;
end;
$$;

revoke all on function public.partner_resubmit_product_share_v2(uuid,uuid,uuid,text,text[],text)
  from public, anon, authenticated;
grant execute on function public.partner_resubmit_product_share_v2(uuid,uuid,uuid,text,text[],text)
  to authenticated;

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
          s.rounding_increment,s.suggested_points
        from public.enterprise_share_plans p
        join public.enterprises e on e.id=p.enterprise_id
        left join lateral private.service_share_point_suggestion_v2(p.reference_value_twd) s on true
        where p.resource_type in ('product','service') and p.status='proposed'
        order by p.created_at desc,p.id limit 50
      ) q
    ),'[]'::jsonb)
  );
end;
$$;
