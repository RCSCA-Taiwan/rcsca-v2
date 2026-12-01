begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(19);

insert into auth.users(id,email,raw_user_meta_data) values
 ('af100000-0000-4000-8000-000000000001','stock-admin@example.invalid','{}'),
 ('af100000-0000-4000-8000-000000000002','stock-member@example.invalid','{}');
insert into public.admin_roles(user_id,role_key) values ('af100000-0000-4000-8000-000000000001','admin');
insert into public.enterprises(id,tax_id,legal_name)
values ('af200000-0000-4000-8000-000000000001','98324573','Product intake fixture');
insert into public.enterprise_share_plans(id,enterprise_id,period_year,resource_type,title,approved_points,committed_quantity,status)
select ('af300000-0000-4000-8000-00000000000'||n)::uuid,'af200000-0000-4000-8000-000000000001',
  2026,case when n=3 then 'service' else 'product' end,'Physical intake fixture',
  case when n=2 then null else 75 end,12,case when n=2 then 'proposed' else 'accepted' end
from generate_series(1,3) n;

create function pg_temp.product_intake(p_plan uuid default 'af300000-0000-4000-8000-000000000001',
  p_quantity integer default 8,p_expires date default '2099-12-31')
returns uuid language sql as $$
  select public.admin_verify_product_intake_v2(p_plan,'af400000-0000-4000-8000-000000000001',p_quantity,
    'BATCH-001',p_expires,'Checked specification and packaging; 8 passed inspection')
$$;

select ok(not has_function_privilege('anon','public.admin_product_intake_workspace_v2()','EXECUTE'),'anon cannot list');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select pg_temp.product_intake()','P0001','admin_required','member cannot record stock');
reset role;

select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*) from jsonb_array_elements(public.admin_product_intake_workspace_v2()->'plans') item
 where item->>'title'='Physical intake fixture'),1::bigint,'only accepted physical plan appears');
select throws_ok($q$select pg_temp.product_intake('af300000-0000-4000-8000-000000000002')$q$,
 'P0001','product_plan_not_eligible','unapproved plan rejected');
select throws_ok($q$select pg_temp.product_intake('af300000-0000-4000-8000-000000000003')$q$,
 'P0001','product_plan_not_eligible','service plan rejected');
select throws_ok($q$select pg_temp.product_intake(p_expires=>'2001-01-01')$q$,
 'P0001','product_batch_expired','expired batch rejected');
select is(pg_temp.product_intake(),'af400000-0000-4000-8000-000000000001'::uuid,'eligible batch enters stock');
select is(pg_temp.product_intake(),'af400000-0000-4000-8000-000000000001'::uuid,'retry reuses receipt');
select throws_ok($q$select pg_temp.product_intake(p_quantity=>9)$q$,
 'P0001','product_intake_request_mismatch','retry cannot change count');
reset role;

select is((select count(*) from public.enterprise_share_receipts r
 join public.enterprise_reward_stock_v2 s on s.receipt_id=r.id
 where r.id='af400000-0000-4000-8000-000000000001' and r.physical_batch_label='BATCH-001'
 and r.physical_expires_on='2099-12-31' and s.received_quantity=8 and s.available_quantity=8
 and s.points_per_unit=75),1::bigint,'receipt and stock preserve actual quantity and authorized points');
select is((select count(*) from public.enterprise_reward_stock_catalog_v2
 where receipt_id='af400000-0000-4000-8000-000000000001'),0::bigint,'no publication mapping created');
set local role authenticated;
select lives_ok($q$select public.admin_link_product_batch_v2('af400000-0000-4000-8000-000000000001')$q$,'verified batch links to draft');
select lives_ok($q$select public.admin_link_product_batch_v2('af400000-0000-4000-8000-000000000001')$q$,'link retry is safe');
reset role;
select is((select count(*) from public.audit_logs where action='physical_stock_catalog_linked_v2'
 and subject_id='af400000-0000-4000-8000-000000000001'),1::bigint,'link recorded only once');
select is((select c.status::text from public.reward_catalog c join public.enterprise_reward_stock_catalog_v2 l on l.reward_id=c.id
 where l.receipt_id='af400000-0000-4000-8000-000000000001'),'draft','catalog stays private');
select throws_ok($q$update public.reward_catalog set status='approved' where id=(
 select reward_id from public.enterprise_reward_stock_catalog_v2 where receipt_id='af400000-0000-4000-8000-000000000001'
)$q$,'P0001','product_inventory_catalog_locked','legacy publication blocked');

insert into public.reward_catalog(id,category,title,point_cost,status,fulfillment_type)
 values ('af500000-0000-4000-8000-000000000001','daily','Expiry filter fixture',75,'approved','delivery');
insert into public.enterprise_share_receipts(id,plan_id,quantity,kind,verified_at,verified_by,physical_expires_on)
values ('af400000-0000-4000-8000-000000000002','af300000-0000-4000-8000-000000000001',2,
 'physical_stock',now(),'af100000-0000-4000-8000-000000000001','2001-01-01');
select public.enterprise_reward_stock_intake_v2('af400000-0000-4000-8000-000000000002');
set local role authenticated;
select throws_ok($q$select public.admin_link_product_batch_v2('af400000-0000-4000-8000-000000000002')$q$,
 'P0001','product_batch_not_eligible','expired batch cannot link');
reset role;
insert into public.enterprise_reward_stock_catalog_v2(receipt_id,reward_id,linked_by)
values ('af400000-0000-4000-8000-000000000002','af500000-0000-4000-8000-000000000001','af100000-0000-4000-8000-000000000001');
select is(public.enterprise_reward_available_v2('af500000-0000-4000-8000-000000000001'),0::bigint,'expired batch excluded from available quantity');
select throws_ok($q$select public.enterprise_stock_reserve_v2(
 'af100000-0000-4000-8000-000000000002','af600000-0000-4000-8000-000000000001','af500000-0000-4000-8000-000000000001',1
)$q$,'P0001','Insufficient verified stock','expired batch cannot be allocated');
select * from finish();
rollback;
