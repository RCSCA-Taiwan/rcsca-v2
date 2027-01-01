alter table public.enterprise_share_plans
  add column renewed_from_plan_id uuid references public.enterprise_share_plans(id);

create unique index enterprise_share_plans_active_product_renewal
  on public.enterprise_share_plans(renewed_from_plan_id,period_year,coalesce(period_quarter,0))
  where renewed_from_plan_id is not null and status <> 'withdrawn';

create function public.partner_renew_product_share_v2(
  p_source_plan uuid, p_operation uuid, p_year integer, p_quarter integer, p_quantity integer,
  p_reference_value numeric, p_reference_evidence text, p_evidence text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_source public.enterprise_share_plans%rowtype;
  v_reference_evidence text := nullif(btrim(p_reference_evidence),'');
  v_evidence text := nullif(btrim(p_evidence),'');
  v_payload_hash text;
begin
  select * into v_source from public.enterprise_share_plans p
    where p.id=p_source_plan and p.resource_type='product'
      and private.partner_offer_member(p.enterprise_id,true) for no key update;
  if not found then raise exception 'enterprise_editor_required'; end if;

  if p_operation is null or p_year is null or p_year not between 2026 and 2100
    or (p_quarter is not null and p_quarter not between 1 and 4)
    or p_quantity is null or p_quantity<1
    or (p_reference_value is null) <> (v_reference_evidence is null)
    or p_reference_value not between 1 and 9999999999 or p_reference_value<>trunc(p_reference_value)
    or length(v_reference_evidence)>2000 or length(v_evidence)>2000
  then raise exception 'invalid_product_share_renewal'; end if;
  if (p_year,coalesce(p_quarter,1)) <= (v_source.period_year,coalesce(v_source.period_quarter,4))
  then raise exception 'product_share_renewal_period_not_later'; end if;

  -- Verify retries without storing private evidence in the general audit log.
  v_payload_hash := encode(sha256(convert_to(jsonb_build_array(
    trunc(p_reference_value),v_reference_evidence,v_evidence
  )::text,'UTF8')),'hex');
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-share-renewal:'||p_operation::text,0));
  if exists (select 1 from public.enterprise_share_plans where id=p_operation) then
    if exists (
      select 1 from public.enterprise_share_plans p
      join public.audit_logs a on a.subject_id=p.id::text and a.subject_type='enterprise_share_plan'
        and a.action='partner_product_share_renewed_v2' and a.actor_user_id=v_actor
      where p.id=p_operation and p.renewed_from_plan_id=p_source_plan
        and p.period_year=p_year and p.period_quarter is not distinct from p_quarter
        and p.committed_quantity=p_quantity
        and a.note=v_payload_hash
    ) then return p_operation; end if;
    raise exception 'product_share_renewal_request_mismatch';
  end if;

  if v_source.status not in ('accepted','completed') then raise exception 'product_share_renewal_source_not_approved'; end if;
  if exists (
    select 1 from public.enterprise_share_plans
    where renewed_from_plan_id=p_source_plan and period_year=p_year
      and period_quarter is not distinct from p_quarter and status<>'withdrawn'
  ) then raise exception 'product_share_renewal_already_submitted'; end if;

  insert into public.enterprise_share_plans(
    id,enterprise_id,resource_type,title,description,specification,period_year,period_quarter,
    committed_quantity,reference_value_twd,reference_value_evidence,product_evidence,renewed_from_plan_id
  ) values (
    p_operation,v_source.enterprise_id,'product',v_source.title,v_source.description,v_source.specification,
    p_year,p_quarter,p_quantity,p_reference_value,v_reference_evidence,v_evidence,p_source_plan
  );
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id,note)
  values(v_actor,'enterprise','partner_product_share_renewed_v2','enterprise_share_plan',p_operation::text,v_payload_hash);
  return p_operation;
end;
$$;

revoke all on function public.partner_renew_product_share_v2(uuid,uuid,integer,integer,integer,numeric,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.partner_renew_product_share_v2(uuid,uuid,integer,integer,integer,numeric,text,text)
  to authenticated;
