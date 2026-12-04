begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(13);

insert into auth.users(id,email,raw_user_meta_data) values
 ('ac100000-0000-4000-8000-000000000001','capacity-admin@example.invalid','{}'),
 ('ac100000-0000-4000-8000-000000000002','capacity-member@example.invalid','{}');
insert into public.admin_roles(user_id,role_key) values ('ac100000-0000-4000-8000-000000000001','admin');
insert into public.enterprises(id,tax_id,legal_name)
values ('ac200000-0000-4000-8000-000000000001','98324569','Capacity fixture enterprise');
insert into public.enterprise_share_plans(id,enterprise_id,period_year,resource_type,title,approved_points,committed_quantity,status,valid_until)
select ('ac300000-0000-4000-8000-00000000000'||n)::uuid,'ac200000-0000-4000-8000-000000000001',2026,
  'service','Capacity fixture',50,1,
  case when n=2 then 'proposed' else 'accepted' end,
  case when n=3 then date '2020-01-01' end
from generate_series(1,3) n;

select ok(not has_function_privilege('anon','public.admin_confirmable_service_plans_v2()','EXECUTE'),'anon cannot list');
select ok(not has_function_privilege('service_role','public.admin_verify_service_capacity_v2(uuid,uuid,integer,text)','EXECUTE'),'service role cannot verify');
select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select public.admin_confirmable_service_plans_v2()','P0001','admin_required','member cannot list');
select throws_ok($q$select public.admin_verify_service_capacity_v2(
 'ac300000-0000-4000-8000-000000000001','ac400000-0000-4000-8000-000000000001',2,'Company confirmation'
)$q$,'P0001','admin_required','member cannot verify');
reset role;

select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*) from public.admin_confirmable_service_plans_v2() where title='Capacity fixture'),
 1::bigint,'only accepted unexpired plan is listed');
select throws_ok($q$select public.admin_verify_service_capacity_v2(
 'ac300000-0000-4000-8000-000000000002','ac400000-0000-4000-8000-000000000001',2,'Company confirmation'
)$q$,'P0001','service_plan_not_eligible','proposed plan cannot create verified inventory');
select throws_ok($q$select public.admin_verify_service_capacity_v2(
 'ac300000-0000-4000-8000-000000000001','ac400000-0000-4000-8000-000000000001',2,' '
)$q$,'P0001','invalid_service_verification','confirmation evidence required');
select is(public.admin_verify_service_capacity_v2(
 'ac300000-0000-4000-8000-000000000001','ac400000-0000-4000-8000-000000000001',2,'Company confirmation'
),'ac400000-0000-4000-8000-000000000001'::uuid,'confirmed quantity is recorded separately from commitment');
select is(public.admin_verify_service_capacity_v2(
 'ac300000-0000-4000-8000-000000000001','ac400000-0000-4000-8000-000000000001',2,'Company confirmation'
),'ac400000-0000-4000-8000-000000000001'::uuid,'identical retry returns original receipt');
select throws_ok($q$select public.admin_verify_service_capacity_v2(
 'ac300000-0000-4000-8000-000000000001','ac400000-0000-4000-8000-000000000001',3,'Company confirmation'
)$q$,'P0001','service_verification_request_mismatch','retry cannot change quantity');
select is((select verified_quantity from public.admin_confirmed_service_receipts_v2()
 where receipt_id='ac400000-0000-4000-8000-000000000001'),2,'receipt available to existing intake queue');
reset role;

select is((select count(*) from public.audit_logs where action='service_capacity_verified_v2'
 and subject_id='ac400000-0000-4000-8000-000000000001'
 and actor_user_id='ac100000-0000-4000-8000-000000000001'),1::bigint,'single attributed audit entry');
select is((select count(*) from public.enterprise_service_vouchers
 where receipt_id='ac400000-0000-4000-8000-000000000001'),0::bigint,'verification alone does not create vouchers');
select * from finish();
rollback;
