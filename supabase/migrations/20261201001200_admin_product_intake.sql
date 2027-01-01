alter table public.enterprise_share_receipts
  add column physical_batch_label text,
  add column physical_expires_on date;

create function public.admin_product_intake_workspace_v2()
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
        select r.id,p.title,r.quantity,r.physical_batch_label,r.physical_expires_on,r.verified_at
        from public.enterprise_share_receipts r
        join public.enterprise_share_plans p on p.id=r.plan_id
        join public.enterprise_reward_stock_v2 s on s.receipt_id=r.id
        where r.kind='physical_stock'
        order by r.verified_at desc,r.id limit 20
      ) q
    ),'[]'::jsonb)
  );
end;
$$;

create function public.admin_verify_product_intake_v2(
  p_plan uuid,p_operation uuid,p_quantity integer,p_batch text,p_expires_on date,p_note text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_now timestamptz := statement_timestamp();
  v_batch text := btrim(coalesce(p_batch,''));
  v_note text := btrim(coalesce(p_note,''));
  v_receipt public.enterprise_share_receipts%rowtype;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if p_plan is null or p_operation is null or p_quantity is null or p_quantity<1
    or length(v_batch) not between 1 and 180 or length(v_note) not between 1 and 2000
  then raise exception 'invalid_product_intake'; end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('product-intake:'||p_operation::text,0)
  );
  select * into v_receipt from public.enterprise_share_receipts where id=p_operation;
  if found then
    if v_receipt.plan_id is distinct from p_plan or v_receipt.kind<>'physical_stock'
      or v_receipt.verified_by is distinct from v_actor or v_receipt.quantity is distinct from p_quantity
      or v_receipt.physical_batch_label is distinct from v_batch
      or v_receipt.physical_expires_on is distinct from p_expires_on
      or v_receipt.reference_note is distinct from v_note
      or not exists (select 1 from public.enterprise_reward_stock_v2 where receipt_id=p_operation)
    then raise exception 'product_intake_request_mismatch'; end if;
    return p_operation;
  end if;

  if p_expires_on is not null and (not isfinite(p_expires_on) or p_expires_on<(v_now at time zone 'Asia/Taipei')::date)
  then raise exception 'product_batch_expired'; end if;

  perform 1 from public.enterprise_share_plans
    where id=p_plan and resource_type='product' and status in ('accepted','completed')
      and approved_points is not null
      and (valid_until is null or valid_until >= (v_now at time zone 'Asia/Taipei')::date)
    for update;
  if not found then raise exception 'product_plan_not_eligible'; end if;

  insert into public.enterprise_share_receipts(
    id,plan_id,quantity,kind,reference_note,received_at,received_by,verified_at,verified_by,
    physical_batch_label,physical_expires_on
  ) values (
    p_operation,p_plan,p_quantity,'physical_stock',v_note,v_now,v_actor,v_now,v_actor,
    v_batch,p_expires_on
  );
  perform public.enterprise_reward_stock_intake_v2(p_operation);
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id,note)
  values(v_actor,'admin','physical_stock_verified_v2','enterprise_share_receipt',p_operation::text,p_plan::text);
  return p_operation;
end;
$$;

revoke all on function public.admin_product_intake_workspace_v2(),
  public.admin_verify_product_intake_v2(uuid,uuid,integer,text,date,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_product_intake_workspace_v2(),
  public.admin_verify_product_intake_v2(uuid,uuid,integer,text,date,text) to authenticated;
