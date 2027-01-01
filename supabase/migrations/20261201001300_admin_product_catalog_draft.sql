-- Internal catalogue references. The legacy redemption route must never publish these drafts.
create table private.enterprise_product_catalog_v2 (
  plan_id uuid primary key references public.enterprise_share_plans(id),
  reward_id uuid not null unique references public.reward_catalog(id)
);
alter table private.enterprise_product_catalog_v2 enable row level security;
revoke all on private.enterprise_product_catalog_v2 from public,anon,authenticated,service_role;

create function private.guard_product_inventory_catalog_v2()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if exists(select 1 from private.enterprise_product_catalog_v2 where reward_id=old.id)
    and (new.status<>'draft' or new.fulfillment_type<>'delivery'
      or new.enterprise_id is distinct from old.enterprise_id
      or new.point_cost is distinct from old.point_cost)
  then raise exception 'product_inventory_catalog_locked'; end if;
  return new;
end;
$$;
revoke all on function private.guard_product_inventory_catalog_v2() from public,anon,authenticated,service_role;
create trigger guard_product_inventory_catalog_v2
  before update of status,fulfillment_type,enterprise_id,point_cost on public.reward_catalog
  for each row execute function private.guard_product_inventory_catalog_v2();

create function public.admin_link_product_batch_v2(p_receipt uuid)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_plan public.enterprise_share_plans%rowtype;
  v_receipt public.enterprise_share_receipts%rowtype;
  v_stock public.enterprise_reward_stock_v2%rowtype;
  v_reward uuid;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  select * into v_plan from public.enterprise_share_plans
    where id=(select plan_id from public.enterprise_share_receipts where id=p_receipt) for update;
  if not found then raise exception 'product_batch_not_eligible'; end if;

  select reward_id into v_reward from public.enterprise_reward_stock_catalog_v2 where receipt_id=p_receipt;
  if found then return v_reward; end if;

  select * into v_receipt from public.enterprise_share_receipts where id=p_receipt;
  select * into v_stock from public.enterprise_reward_stock_v2 where receipt_id=p_receipt;
  if not found or v_receipt.kind<>'physical_stock' or v_receipt.verified_at is null or v_receipt.verified_by is null
    or v_plan.resource_type<>'product' or v_plan.status not in ('accepted','completed')
    or v_plan.approved_points is distinct from v_stock.points_per_unit
    or v_stock.available_quantity<1
    or coalesce(least(v_receipt.physical_expires_on,v_plan.valid_until),'infinity'::date)
      < (now() at time zone 'Asia/Taipei')::date
  then raise exception 'product_batch_not_eligible'; end if;

  select reward_id into v_reward from private.enterprise_product_catalog_v2 where plan_id=v_plan.id;
  if not found then
    insert into public.reward_catalog(enterprise_id,category,title,description,point_cost,status,fulfillment_type)
    values(v_plan.enterprise_id,'daily',v_plan.title,v_plan.description,v_stock.points_per_unit,'draft','delivery')
    returning id into v_reward;
    insert into private.enterprise_product_catalog_v2(plan_id,reward_id) values(v_plan.id,v_reward);
  elsif not exists(select 1 from public.reward_catalog where id=v_reward and point_cost=v_stock.points_per_unit) then
    raise exception 'product_batch_not_eligible';
  end if;

  insert into public.enterprise_reward_stock_catalog_v2(receipt_id,reward_id,linked_by)
  values(p_receipt,v_reward,v_actor);
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id,note)
  values(v_actor,'admin','physical_stock_catalog_linked_v2','enterprise_share_receipt',p_receipt::text,v_reward::text);
  return v_reward;
end;
$$;
revoke all on function public.admin_link_product_batch_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_link_product_batch_v2(uuid) to authenticated;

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
        select r.id,p.title,r.quantity,r.physical_batch_label,r.physical_expires_on,r.verified_at,l.reward_id as catalog_draft_id,
          coalesce(least(r.physical_expires_on,p.valid_until),'infinity'::date)<(now() at time zone 'Asia/Taipei')::date as expired
        from public.enterprise_share_receipts r
        join public.enterprise_share_plans p on p.id=r.plan_id
        join public.enterprise_reward_stock_v2 s on s.receipt_id=r.id
        left join public.enterprise_reward_stock_catalog_v2 l on l.receipt_id=r.id
        where r.kind='physical_stock'
        order by r.verified_at desc,r.id limit 20
      ) q
    ),'[]'::jsonb)
  );
end;
$$;

create or replace function public.enterprise_reward_available_v2(p_reward uuid)
returns bigint language sql stable security invoker set search_path='' as $$
 select coalesce(sum(s.available_quantity),0)
 from public.enterprise_reward_stock_catalog_v2 l
 join public.enterprise_reward_stock_v2 s on s.receipt_id=l.receipt_id
 join public.enterprise_share_receipts r on r.id=s.receipt_id
 join public.enterprise_share_plans p on p.id=r.plan_id
 join public.reward_catalog c on c.id=l.reward_id
 where l.reward_id=p_reward and c.status='approved'
 and c.point_cost=s.points_per_unit
 and p.status in ('accepted','completed')
 and r.verified_at is not null and r.verified_by is not null
 and (r.physical_expires_on is null or r.physical_expires_on>=(now() at time zone 'Asia/Taipei')::date)
 and (p.valid_from is null or p.valid_from <= (now() at time zone 'Asia/Taipei')::date)
 and (p.valid_until is null or p.valid_until >= (now() at time zone 'Asia/Taipei')::date)
 and (c.starts_at is null or c.starts_at<=now())
 and (c.ends_at is null or c.ends_at>now())
$$;

create or replace function public.enterprise_stock_reserve_v2(p_user uuid,p_request uuid,p_reward uuid,p_quantity integer)
returns uuid language plpgsql security invoker set search_path='' as $$
declare v_id uuid; v_old public.enterprise_stock_reservations_v2%rowtype; v_left integer; v_take integer; b record;
begin
 if p_user is null or p_request is null or p_reward is null or p_quantity is null or p_quantity<=0 then raise exception 'Invalid reservation'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('enterprise-stock:'||p_user::text||':'||p_request::text,0));
 select * into v_old from public.enterprise_stock_reservations_v2 where user_id=p_user and request_id=p_request;
 if found then
 select * into strict v_old from public.enterprise_stock_reservations_v2 where id=v_old.id for update;
 if v_old.released_at is not null then raise exception 'Reservation already released'; end if;
 if v_old.reward_id<>p_reward or v_old.quantity<>p_quantity then raise exception 'Reservation request mismatch'; end if;
 return v_old.id;
 end if;
 perform 1 from public.reward_catalog where id=p_reward and status='approved' for update;
 if not found then raise exception 'Reward unavailable'; end if;
 insert into public.enterprise_stock_reservations_v2(user_id,request_id,reward_id,quantity) values(p_user,p_request,p_reward,p_quantity) returning id into v_id;
 v_left:=p_quantity;
 for b in select s.receipt_id,s.available_quantity
 from public.enterprise_reward_stock_catalog_v2 l
 join public.enterprise_reward_stock_v2 s on s.receipt_id=l.receipt_id
 join public.enterprise_share_receipts r on r.id=s.receipt_id
 join public.enterprise_share_plans p on p.id=r.plan_id
 join public.reward_catalog c on c.id=l.reward_id
 where l.reward_id=p_reward and c.status='approved' and c.point_cost=s.points_per_unit
 and p.status in ('accepted','completed') and r.verified_at is not null and r.verified_by is not null
 and s.available_quantity>0
 and (r.physical_expires_on is null or r.physical_expires_on>=(now() at time zone 'Asia/Taipei')::date)
 and (p.valid_from is null or p.valid_from<=(now() at time zone 'Asia/Taipei')::date)
 and (p.valid_until is null or p.valid_until>=(now() at time zone 'Asia/Taipei')::date)
 and (c.starts_at is null or c.starts_at<=now()) and (c.ends_at is null or c.ends_at>now())
 order by least(r.physical_expires_on,p.valid_until) nulls last,s.receipt_id for update of s
 loop
 v_take:=least(v_left,b.available_quantity);
 update public.enterprise_reward_stock_v2 set available_quantity=available_quantity-v_take where receipt_id=b.receipt_id;
 insert into public.enterprise_stock_allocations_v2 values(v_id,b.receipt_id,v_take);
 v_left:=v_left-v_take;
 exit when v_left=0;
 end loop;
 if v_left<>0 then raise exception 'Insufficient verified stock'; end if;
 return v_id;
end $$;
