begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(31);

insert into auth.users(id,email,raw_user_meta_data) values
 ('fa100000-0000-4000-8000-000000000001','group-buy-preview-seller@example.invalid','{}'),
 ('fa100000-0000-4000-8000-000000000002','group-buy-preview-buyer@example.invalid','{}'),
 ('fa100000-0000-4000-8000-000000000003','group-buy-preview-admin@example.invalid','{}');
insert into public.admin_roles(user_id,role_key) values ('fa100000-0000-4000-8000-000000000003','admin');
insert into public.memberships(user_id,membership_type,status)
values ('fa100000-0000-4000-8000-000000000002','annual','active');
insert into private.membership_register(user_id,membership_year,membership_type,full_name,member_since,confirmed_by)
values ('fa100000-0000-4000-8000-000000000002',extract(year from now() at time zone 'Asia/Taipei')::int,
 'annual','Synthetic buyer',(now() at time zone 'Asia/Taipei')::date,'fa100000-0000-4000-8000-000000000003');
insert into public.enterprises(id,tax_id,legal_name,status)
values ('fa200000-0000-4000-8000-000000000001','98324579','Synthetic seller','approved');
insert into public.enterprise_users(enterprise_id,user_id,role)
values ('fa200000-0000-4000-8000-000000000001','fa100000-0000-4000-8000-000000000001','editor');
insert into private.group_buy_application_preview_v2 values ('fa100000-0000-4000-8000-000000000001');
insert into private.group_buy_checkout_preview_users_v2 values ('fa100000-0000-4000-8000-000000000002');
insert into private.group_buy_checkout_preview_operators_v2 values ('fa100000-0000-4000-8000-000000000003');

insert into storage.objects(bucket_id,name) values ('group-buy-application-photos','fa100000-0000-4000-8000-000000000001/fa300000-0000-4000-8000-000000000010.jpg');
create function pg_temp.switch_actor(p_user uuid)
returns text language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',p_user,'role','authenticated')::text,true)
$$;

select pg_temp.switch_actor('fa100000-0000-4000-8000-000000000001');
set local role authenticated;
select set_config('test.e2e_proposal',public.submit_group_buy_application_with_photos_v2(
 'fa300000-0000-4000-8000-000000000001','fa200000-0000-4000-8000-000000000001',
 '{"title":"Synthetic bundle","description":"Fixture","item_type":"bundle","retail_price":"3000",
 "group_price":"2500","quantity_limit":"50","per_buyer_limit":"2","retail_evidence":"Fixture",
 "fulfillment_terms":"Fixture","return_terms":"Fixture","gifts":[],
 "shipping":[{"method":"home","fee_per_box":"60","units_per_box":"2","free_from_units":""}]}'::jsonb,
 array['fa100000-0000-4000-8000-000000000001/fa300000-0000-4000-8000-000000000010.jpg']::text[])::text,true);
select is((select status from public.my_group_buy_application_reviews_v2() where id=current_setting('test.e2e_proposal')::uuid),
 'submitted','seller sees their proposal');
select throws_ok($q$select public.member_group_buy_preview_details_v2(current_setting('test.e2e_proposal')::uuid)$q$,
 'P0001','group_buy_preview_unavailable','draft detail is not a buyer offer');
select throws_ok($q$select public.admin_group_buy_application_queue_v2()$q$,'P0001','admin_required','seller cannot review');
reset role;

select pg_temp.switch_actor('fa100000-0000-4000-8000-000000000003');
set local role authenticated;
select lives_ok($q$select public.admin_group_buy_application_action_v2(current_setting('test.e2e_proposal')::uuid,'approve')$q$,
 'administrator approves the proposal and stores fees and shipping');
select lives_ok($q$select public.admin_group_buy_application_action_v2(current_setting('test.e2e_proposal')::uuid,'schedule',
 p_week=>(date_trunc('week',now() at time zone 'Asia/Taipei')::date+21))$q$,'administrator schedules the proposal');
select lives_ok($q$select public.admin_set_group_buy_checkout_preview_v2(current_setting('test.e2e_proposal')::uuid,true)$q$,
 'authorized operator opens only preview');
reset role;

select pg_temp.switch_actor('fa100000-0000-4000-8000-000000000002');
set local role authenticated;
select is(public.member_group_buy_preview_quote_v2(current_setting('test.e2e_proposal')::uuid,'home',1),60::numeric,
 'buyer sees the approved box rate');
select is(public.member_group_buy_preview_details_v2(current_setting('test.e2e_proposal')::uuid)->>'item_type',
 'bundle','approved campaign exposes its product type');
select is((public.member_group_buy_preview_details_v2(current_setting('test.e2e_proposal')::uuid)->'shipping'->0->>'units_per_box')::int,
 2,'buyer sees approved per-box capacity');
select is((select count(*) from storage.objects where bucket_id='group-buy-application-photos'
 and name='fa100000-0000-4000-8000-000000000001/fa300000-0000-4000-8000-000000000010.jpg'),1::bigint,'allowed buyer can read the approved product photo');
select throws_ok($q$select public.member_confirm_group_buy_preview_checkout_v2(current_setting('test.e2e_proposal')::uuid,
 'fa300000-0000-4000-8000-000000000002',1,60,
 '{"method":"home","name":"Fixture","phone":"0900000000","address":"Synthetic road"}'::jsonb,repeat('0',64))$q$,
 'P0001','group_buy_preview_terms_changed','stale terms cannot reserve inventory');
select set_config('test.e2e_order',public.member_confirm_group_buy_preview_checkout_v2(
 current_setting('test.e2e_proposal')::uuid,'fa300000-0000-4000-8000-000000000002',1,60,
 '{"method":"home","name":"Fixture","phone":"0900000000","address":"Synthetic road"}'::jsonb,
 public.member_group_buy_preview_details_v2(current_setting('test.e2e_proposal')::uuid)->>'terms_version')::text,true);
select is(public.member_group_buy_preview_order_terms_v2(current_setting('test.e2e_order')::uuid)->'terms'->>'return_terms',
 'Fixture','buyer can read accepted return terms');
select is((select remaining from public.member_group_buy_checkout_previews_v2() where proposal_id=current_setting('test.e2e_proposal')::uuid),
 49::bigint,'preview checkout reserves one unit');
select set_config('test.e2e_report',public.member_report_group_buy_preview_payment_v2(
 current_setting('test.e2e_order')::uuid,'fa300000-0000-4000-8000-000000000003',2560,now(),'12345')::text,true);
reset role;

select pg_temp.switch_actor('fa100000-0000-4000-8000-000000000001');
set local role authenticated;
select is((select count(*) from public.my_group_buy_preview_dispatch_queue_v2()),0::bigint,'recipient hidden before matched payment');
select is((select count(*) from public.my_group_buy_preview_dispatch_export_v2(current_setting('test.e2e_proposal')::uuid)),
 0::bigint,'unverified orders cannot be exported');
reset role;

select pg_temp.switch_actor('fa100000-0000-4000-8000-000000000003');
set local role authenticated;
select lives_ok($q$select public.admin_review_group_buy_preview_payment_v2(
 current_setting('test.e2e_report')::uuid,'matched','TEST-E2E-PAY',null)$q$,'operator matches payment');
reset role;
select pg_temp.switch_actor('fa100000-0000-4000-8000-000000000001');
set local role authenticated;
select is((select recipient_name from public.my_group_buy_preview_dispatch_queue_v2() where order_id=current_setting('test.e2e_order')::uuid),
 'Fixture','verified seller sees synthetic recipient');
select is((select recipient_phone from public.my_group_buy_preview_dispatch_export_v2(current_setting('test.e2e_proposal')::uuid)),
 '0900000000','export includes the selected campaign’s pending recipient');
select lives_ok($q$select public.seller_dispatch_group_buy_preview_v2(
 current_setting('test.e2e_order')::uuid,'Fixture carrier','TEST-E2E-SHIP')$q$,'seller dispatches in preview');
select is((select count(*) from public.my_group_buy_preview_dispatch_export_v2(current_setting('test.e2e_proposal')::uuid)),
 0::bigint,'dispatched orders disappear from the export');
reset role;

select pg_temp.switch_actor('fa100000-0000-4000-8000-000000000002');
set local role authenticated;
select is((select count(*) from public.my_group_buy_preview_dispatch_export_v2(current_setting('test.e2e_proposal')::uuid)),
 0::bigint,'buyer cannot export seller shipping data');
select lives_ok($q$select public.member_receive_group_buy_preview_v2(current_setting('test.e2e_order')::uuid)$q$,
 'buyer confirms receipt');
select lives_ok($q$select public.member_open_group_buy_preview_dispute_v2(current_setting('test.e2e_order')::uuid,
 'damaged','Synthetic damage report')$q$,'buyer opens a delivery dispute');
reset role;

select pg_temp.switch_actor('fa100000-0000-4000-8000-000000000003');
set local role authenticated;
select is(public.admin_group_buy_preview_settlement_v2(current_setting('test.e2e_proposal')::uuid)->>'status',
 'held','unresolved dispute holds settlement estimate');
select lives_ok($q$select public.admin_resolve_group_buy_preview_dispute_v2(current_setting('test.e2e_order')::uuid,
 'upheld','Synthetic resolution')$q$,'operator resolves dispute');
select lives_ok($q$select public.admin_record_group_buy_preview_refund_v2(current_setting('test.e2e_order')::uuid,
 200,10,'TEST-E2E-REFUND')$q$,'operator records separate product and freight refunds');
select is((public.admin_group_buy_preview_settlement_v2(current_setting('test.e2e_proposal')::uuid)->>'estimated_product_net')::numeric,
 280::numeric,'partial refund still counts one effective order and excludes freight');
reset role;

select is((select status from public.group_buy_v2_orders where id=current_setting('test.e2e_order')::uuid),
 'reserved','preview did not mutate formal payment or fulfillment state');
update public.group_buy_proposals_v2 set return_terms='Changed later'
 where id=current_setting('test.e2e_proposal')::uuid;
set local role authenticated;
select is(public.member_group_buy_preview_order_terms_v2(current_setting('test.e2e_order')::uuid),
 null::jsonb,'administrator account has no buyer receipt through the member API');
reset role;
select pg_temp.switch_actor('fa100000-0000-4000-8000-000000000002');
set local role authenticated;
select is(public.member_group_buy_preview_order_terms_v2(current_setting('test.e2e_order')::uuid)->'terms'->>'return_terms',
 'Fixture','saved terms remain unchanged after proposal edits');
reset role;
select is((select status from public.group_buy_proposals_v2 where id=current_setting('test.e2e_proposal')::uuid),
 'scheduled','preview did not open the campaign');
select * from finish();
rollback;
