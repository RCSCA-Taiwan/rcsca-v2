begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(12);

insert into auth.users(id,email,raw_user_meta_data) values
 ('ad100000-0000-4000-8000-000000000001','commitment-admin@example.invalid','{}'),
 ('ad100000-0000-4000-8000-000000000002','commitment-member@example.invalid','{}');
insert into public.admin_roles(user_id,role_key) values ('ad100000-0000-4000-8000-000000000001','admin');
insert into public.enterprises(id,tax_id,legal_name,status)
values ('ad200000-0000-4000-8000-000000000001','98324570','Commitment fixture enterprise','approved');

select set_config('request.jwt.claims','{"sub":"ad100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.admin_service_share_plan_queue_v2('Commitment fixture')$q$,
 'P0001','admin_required','member cannot read review queue');
reset role;

select set_config('request.jwt.claims','{"sub":"ad100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is(jsonb_array_length(public.admin_service_share_plan_queue_v2('98324570')->'enterprises'),1,'find approved enterprise by tax ID');
select lives_ok($q$select public.admin_create_service_share_plan_v2(
 'ad300000-0000-4000-8000-000000000001','ad200000-0000-4000-8000-000000000001',
 'Commitment fixture','Studio session',2027,2,5,101,'Price list'
)$q$,'admin registers service commitment');
select lives_ok($q$select public.admin_create_service_share_plan_v2(
 'ad300000-0000-4000-8000-000000000001','ad200000-0000-4000-8000-000000000001',
 'Commitment fixture','Studio session',2027,2,5,101,'Price list'
)$q$,'creation retries safely');
select set_config('test.share_plan_version',(
 select item->>'updated_at' from jsonb_array_elements(public.admin_service_share_plan_queue_v2()->'plans') item
 where item->>'id'='ad300000-0000-4000-8000-000000000001'
),true);
select is((select count(*) from public.admin_confirmable_service_plans_v2() where plan_id='ad300000-0000-4000-8000-000000000001'),0::bigint,'proposal cannot be verified');
select throws_ok($q$select public.admin_review_service_share_plan_version_v2(
 'ad300000-0000-4000-8000-000000000001','ad400000-0000-4000-8000-000000000001','approved',220,'',null,null,current_setting('test.share_plan_version')::timestamptz
)$q$,'P0001','service_share_review_reason_required','manual points without policy require reason');
reset role;

insert into public.enterprise_share_points_policies(id,points_per_twd,rounding_increment,effective_from,approved_by)
values ('ad500000-0000-4000-8000-000000000001',2,10,now(),'ad100000-0000-4000-8000-000000000001');
set local role authenticated;
select is((select (item->>'suggested_points')::integer
 from jsonb_array_elements(public.admin_service_share_plan_queue_v2()->'plans') item
 where item->>'id'='ad300000-0000-4000-8000-000000000001'),210,'uses effective policy and rounds up');
select throws_ok($q$select public.admin_review_service_share_plan_version_v2(
 'ad300000-0000-4000-8000-000000000001','ad400000-0000-4000-8000-000000000001','approved',210,'',null,null,current_setting('test.share_plan_version')::timestamptz
)$q$,'P0001','service_share_suggestion_changed','refresh required after policy change');
select lives_ok($q$select public.admin_review_service_share_plan_version_v2(
 'ad300000-0000-4000-8000-000000000001','ad400000-0000-4000-8000-000000000001','approved',220,'Reviewed service scope',
 'ad500000-0000-4000-8000-000000000001',210,current_setting('test.share_plan_version')::timestamptz
)$q$,'explicit decision saves approved points');
select lives_ok($q$select public.admin_review_service_share_plan_version_v2(
 'ad300000-0000-4000-8000-000000000001','ad400000-0000-4000-8000-000000000001','approved',220,'Reviewed service scope',
 'ad500000-0000-4000-8000-000000000001',210,current_setting('test.share_plan_version')::timestamptz
)$q$,'identical review retry succeeds');
select is((select approved_points from public.admin_confirmable_service_plans_v2()
 where plan_id='ad300000-0000-4000-8000-000000000001'),220,'approved service becomes available for verification');
reset role;

select is((select count(*) from public.enterprise_share_points_reviews
 where plan_id='ad300000-0000-4000-8000-000000000001' and suggested_points=210 and approved_points=220
   and policy_id='ad500000-0000-4000-8000-000000000001'),1::bigint,'single versioned decision from retry');
select * from finish();
rollback;
