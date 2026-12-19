create function public.partner_product_renewal_progress_v2(p_source uuid)
returns table(
  id uuid, period_year integer, period_quarter integer, status text,
  committed_quantity integer, received_quantity bigint
)
language sql stable security definer set search_path=''
as $$
  select history.id,history.period_year,history.period_quarter,history.status,plan.committed_quantity,
    case when history.status in ('accepted','completed') then
      (select coalesce(sum(batch.received_quantity),0)
       from public.partner_product_intake_batches_v2(history.id) batch)
    end
  from public.partner_product_renewal_history_v2(p_source) history
  join public.enterprise_share_plans plan on plan.id=history.id
  order by history.period_year desc,history.period_quarter desc nulls last,plan.created_at desc,history.id
$$;

revoke all on function public.partner_product_renewal_progress_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.partner_product_renewal_progress_v2(uuid) to authenticated;
