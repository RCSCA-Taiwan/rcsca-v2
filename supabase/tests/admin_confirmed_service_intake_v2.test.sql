begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(13);

insert into auth.users(id,email,raw_user_meta_data) values
 ('ab100000-0000-4000-8000-000000000001','service-admin@example.invalid','{}'),
 ('ab100000-0000-4000-8000-000000000002','service-member@example.invalid','{}');
insert into public.admin_roles(user_id,role_key)
values ('ab100000-0000-4000-8000-000000000001','admin');
insert into public.enterprises(id,tax_id,legal_name)
values ('ab200000-0000-4000-8000-000000000001','98324568','Admin intake fixture enterprise');
insert into public.enterprise_share_plans(id,enterprise_id,period_year,resource_type,title,approved_points,committed_quantity,status)
values ('ab300000-0000-4000-8000-000000000001','ab200000-0000-4000-8000-000000000001',2026,'service','Admin intake fixture',50,2,'accepted');
insert into public.enterprise_share_receipts(id,plan_id,quantity,kind,verified_at,verified_by)
values
 ('ab400000-0000-4000-8000-000000000001','ab300000-0000-4000-8000-000000000001',1,'confirmed_service_capacity',now(),'ab100000-0000-4000-8000-000000000001'),
 ('ab400000-0000-4000-8000-000000000002','ab300000-0000-4000-8000-000000000001',1,'confirmed_service_capacity',null,null);

select ok(not has_function_privilege('anon','public.admin_confirmed_service_receipts_v2()','EXECUTE'),'anonymous cannot list');
select ok(not has_function_privilege('service_role','public.admin_confirmed_service_intake_v2(uuid,uuid,text,text,text)','EXECUTE'),'service role cannot call admin intake');
select set_config('request.jwt.claims','{"sub":"ab100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select public.admin_confirmed_service_receipts_v2()','P0001','admin_required','ordinary member cannot list');
select throws_ok($q$select public.admin_confirmed_service_intake_v2(
 'ab400000-0000-4000-8000-000000000001','ab500000-0000-4000-8000-000000000001','appointment','Booking','Service'
)$q$,'P0001','admin_required','ordinary member cannot intake');
reset role;

select set_config('request.jwt.claims','{"sub":"ab100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*) from public.admin_confirmed_service_receipts_v2() where title='Admin intake fixture'),1::bigint,'only verified receipt is listed');
select throws_ok($q$select public.admin_confirmed_service_intake_v2(
 'ab400000-0000-4000-8000-000000000002','ab500000-0000-4000-8000-000000000001','appointment','Booking','Service'
)$q$,'P0001','Service receipt not eligible','admin cannot intake unverified receipt');
select throws_ok($q$select public.admin_confirmed_service_intake_v2(
 'ab400000-0000-4000-8000-000000000001','ab500000-0000-4000-8000-000000000001','appointment',' ','Service'
)$q$,'P0001','Invalid service intake details','invalid form rejected atomically');
select lives_ok($q$select public.admin_confirmed_service_intake_v2(
 'ab400000-0000-4000-8000-000000000001','ab500000-0000-4000-8000-000000000001','appointment','Booking','Service'
)$q$,'administrator can enter one seat');
select lives_ok($q$select public.admin_confirmed_service_intake_v2(
 'ab400000-0000-4000-8000-000000000001','ab500000-0000-4000-8000-000000000001','appointment','Booking','Service'
)$q$,'same operation can be retried');
select is((select count(*) from public.admin_confirmed_service_receipts_v2() where title='Admin intake fixture'),0::bigint,'fully entered receipt leaves queue');
reset role;

select is((select count(*) from public.audit_logs where action='confirmed_service_intake_v2'
 and subject_id='ab500000-0000-4000-8000-000000000001'
 and actor_user_id='ab100000-0000-4000-8000-000000000001'),1::bigint,'retry yields one attributed audit entry');
select is((select count(*) from public.reward_catalog where enterprise_id='ab200000-0000-4000-8000-000000000001'
 and point_cost=50 and status='draft' and fulfillment_type='service'),1::bigint,'one matching draft and no orphan');
select throws_ok($q$update public.reward_catalog set status='approved'
 where enterprise_id='ab200000-0000-4000-8000-000000000001'$q$,
 'P0001','service_inventory_catalog_locked','legacy catalog cannot publish this draft');

select * from finish();
rollback;
