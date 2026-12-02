begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(35);
insert into auth.users(id) values ('f1000000-0000-4000-8000-000000000002');
insert into public.group_buy_proposals_v2(id,proposer_user_id,title,retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,scheduled_week,weekly_slot,status)
values ('f2000000-0000-4000-8000-000000000002','f1000000-0000-4000-8000-000000000002','Payment fixture',100,80,50,'fixture','fixture','2099-01-05',1,'open');
insert into public.group_buy_v2_orders(id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at)
values ('f5000000-0000-4000-8000-000000000001','f2000000-0000-4000-8000-000000000002','f1000000-0000-4000-8000-000000000002','f3000000-0000-4000-8000-000000000003',49,80,0,now()-interval '1 hour'),
('f5000000-0000-4000-8000-000000000002','f2000000-0000-4000-8000-000000000002','f1000000-0000-4000-8000-000000000002','f3000000-0000-4000-8000-000000000004',1,80,20,now()+interval '1 hour');
select throws_ok($q$select public.group_buy_v2_transition('f5000000-0000-4000-8000-000000000001','f4000000-0000-4000-8000-000000000002','f1000000-0000-4000-8000-000000000002','bank_verified',3920,'fixture-expired')$q$,'P0001','Invalid payment verification','expired payment rejected');
select throws_ok($q$select public.group_buy_v2_transition('f5000000-0000-4000-8000-000000000002','f4000000-0000-4000-8000-000000000003','f1000000-0000-4000-8000-000000000002','bank_verified',80,'fixture-paid')$q$,'P0001','Invalid payment verification','shipping included in amount');
select is(public.group_buy_v2_transition('f5000000-0000-4000-8000-000000000002','f4000000-0000-4000-8000-000000000003','f1000000-0000-4000-8000-000000000002','bank_verified',100,'fixture-paid'),'paid','exact amount accepted');
select is(public.group_buy_v2_transition('f5000000-0000-4000-8000-000000000002','f4000000-0000-4000-8000-000000000003','f1000000-0000-4000-8000-000000000002','bank_verified',100,'fixture-paid'),'paid','payment retry idempotent');
select lives_ok($q$select public.group_buy_v2_reserve('f2000000-0000-4000-8000-000000000002','f1000000-0000-4000-8000-000000000002','f3000000-0000-4000-8000-000000000005',49,0,now()+interval '1 hour')$q$,'expired capacity reclaimed');
select is((select status from public.group_buy_v2_orders where id='f5000000-0000-4000-8000-000000000001'),'expired','expired order marked');
insert into auth.users(id) values ('f1000000-0000-4000-8000-000000000003');
insert into public.group_buy_v2_staff_permissions(user_id,permission)
values ('f1000000-0000-4000-8000-000000000003','verify_payment');
insert into public.group_buy_v2_orders(id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,is_preview)
select ('f5100000-0000-4000-8000-00000000000'||n)::uuid,
 'f2000000-0000-4000-8000-000000000002','f1000000-0000-4000-8000-000000000002',
 ('f3100000-0000-4000-8000-00000000000'||n)::uuid,1,80,20,now()+interval '1 hour',n=3
from generate_series(1,3) n;
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select private.group_buy_report_payment_v2(
 'f5100000-0000-4000-8000-000000000003','f4100000-0000-4000-8000-000000000001',100,now(),'12345')$q$,
 'P0001','group_buy_payment_order_unavailable','preview order cannot enter real payment reporting');
select set_config('test.formal_payment_report',private.group_buy_report_payment_v2(
 'f5100000-0000-4000-8000-000000000001','f4100000-0000-4000-8000-000000000001',100,now(),'12345')::text,true);
select is(private.group_buy_report_payment_v2(
 'f5100000-0000-4000-8000-000000000001','f4100000-0000-4000-8000-000000000001',100,now(),'12345'),
 current_setting('test.formal_payment_report')::uuid,'same report retries safely');
select is((select status from public.group_buy_v2_orders where id='f5100000-0000-4000-8000-000000000001'),
 'reserved','buyer report alone does not mark paid');
select throws_ok($q$select private.group_buy_review_formal_payment_v2(current_setting('test.formal_payment_report')::uuid,
 'f4100000-0000-4000-8000-000000000002','verified',100,'fixture-bank-1',null)$q$,
 'P0001','group_buy_payment_staff_required','buyer cannot verify payment');
select set_config('test.formal_payment_report_second',private.group_buy_report_payment_v2(
 'f5100000-0000-4000-8000-000000000002','f4100000-0000-4000-8000-000000000003',100,now(),'12345')::text,true);
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select throws_ok($q$select private.group_buy_review_formal_payment_v2(current_setting('test.formal_payment_report')::uuid,
 'f4100000-0000-4000-8000-000000000002','verified',80,'fixture-bank-1',null)$q$,
 'P0001','group_buy_payment_amount_mismatch','actual amount must include the shipping fee');
select is(private.group_buy_review_formal_payment_v2(current_setting('test.formal_payment_report')::uuid,
 'f4100000-0000-4000-8000-000000000002','verified',100,'fixture-bank-1',null),
 'verified','staff verification advances matching order');
select is((select status from public.group_buy_v2_orders where id='f5100000-0000-4000-8000-000000000001'),
 'paid','order state and verification commit together');
select is(private.group_buy_review_formal_payment_v2(current_setting('test.formal_payment_report')::uuid,
 'f4100000-0000-4000-8000-000000000002','verified',100,'fixture-bank-1',null),
 'verified','retry does not write a second verification');
select throws_ok($q$select private.group_buy_review_formal_payment_v2(current_setting('test.formal_payment_report_second')::uuid,
 'f4100000-0000-4000-8000-000000000004','verified',100,' fixture-bank-1 ',null)$q$,
 '23505',null,'same bank reference cannot pay a second order');
select is((select status from public.group_buy_v2_orders where id='f5100000-0000-4000-8000-000000000002'),
 'reserved','duplicate reference rolls back verification');
select is(private.group_buy_review_formal_payment_v2(current_setting('test.formal_payment_report_second')::uuid,
 'f4100000-0000-4000-8000-000000000005','rejected',null,null,'Fixture reason'),
 'rejected','staff may reject an unmatched report');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select set_config('test.formal_payment_corrected',private.group_buy_report_payment_v2(
 'f5100000-0000-4000-8000-000000000002','f4100000-0000-4000-8000-000000000006',100,now(),'54321')::text,true);
select isnt(current_setting('test.formal_payment_corrected'),current_setting('test.formal_payment_report_second'),
 'buyer can submit a corrected report after rejection');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
update public.group_buy_v2_orders set expires_at=now()-interval '1 minute' where id='f5100000-0000-4000-8000-000000000002';
select throws_ok($q$select private.group_buy_review_formal_payment_v2(current_setting('test.formal_payment_corrected')::uuid,
 'f4100000-0000-4000-8000-000000000004','verified',100,'fixture-bank-2',null)$q$,
 'P0001','group_buy_payment_requires_exception_review','late review routes to an exception without marking paid');
select ok(not has_function_privilege('authenticated','private.group_buy_review_formal_payment_v2(uuid,uuid,text,numeric,text,text)','EXECUTE'),
 'formal payment review remains internal');
insert into auth.users(id,email,raw_user_meta_data)
values ('f1000000-0000-4000-8000-000000000004','group-buy-payment-seller@example.invalid','{}');
insert into public.enterprises(id,tax_id,legal_name,display_name,status)
values ('f1200000-0000-4000-8000-000000000004','98324579','Shipping fixture','Shipping fixture','approved');
insert into public.enterprise_users(enterprise_id,user_id,role)
values ('f1200000-0000-4000-8000-000000000004','f1000000-0000-4000-8000-000000000004','editor');
update public.group_buy_proposals_v2
set proposer_user_id='f1000000-0000-4000-8000-000000000004',enterprise_id='f1200000-0000-4000-8000-000000000004',proposer_category='enterprise_shop',
 required_reward_item_quantity=0,fee_base_snapshot=2000,fee_per_order_snapshot=20
where id='f2000000-0000-4000-8000-000000000002';
insert into public.group_buy_v2_fulfillment(order_id,recipient_name,recipient_phone,method,address)
values ('f5100000-0000-4000-8000-000000000001','Fixture buyer','0900000001','home','Fixture house 1'),
 ('f5100000-0000-4000-8000-000000000002','Fixture buyer','0900000001','home','Fixture house 2'),
 ('f5100000-0000-4000-8000-000000000003','Fixture buyer','0900000001','home','Fixture house 3');
select throws_ok($q$select * from private.group_buy_formal_dispatch_queue_v2('f2000000-0000-4000-8000-000000000002')$q$,'P0001','group_buy_formal_order_unavailable','payment reviewer cannot access a seller queue');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000004","role":"authenticated"}',true);
select is((select array_agg(order_id) from private.group_buy_formal_dispatch_queue_v2('f2000000-0000-4000-8000-000000000002')),array['f5100000-0000-4000-8000-000000000001'::uuid],'only the paid formal order enters the seller queue');
select throws_ok($q$select private.group_buy_dispatch_formal_order_v2('f5100000-0000-4000-8000-000000000002','f4300000-0000-4000-8000-000000000001','Fixture carrier','000123')$q$,'P0001','group_buy_formal_order_unavailable','unverified payment cannot dispatch');
select throws_ok($q$select private.group_buy_dispatch_formal_order_v2('f5100000-0000-4000-8000-000000000003','f4300000-0000-4000-8000-000000000001','Fixture carrier','000123')$q$,'P0001','group_buy_formal_order_unavailable','preview order cannot dispatch formally');
insert into public.group_buy_v2_disputes(order_id,opened_by,reason)
values ('f5100000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-000000000002','Fixture dispute');
select is((select count(*) from private.group_buy_formal_dispatch_queue_v2('f2000000-0000-4000-8000-000000000002')),0::bigint,'open dispute removes order from the queue');
select throws_ok($q$select private.group_buy_dispatch_formal_order_v2('f5100000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000001','Fixture carrier','000123')$q$,'P0001','group_buy_dispatch_requires_review','open dispute blocks dispatch');
update public.group_buy_v2_disputes set status='resolved',resolved_by='f1000000-0000-4000-8000-000000000004',resolved_at=now(),resolution='Fixture resolved'
where order_id='f5100000-0000-4000-8000-000000000001';
select is(private.group_buy_dispatch_formal_order_v2('f5100000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000001','Fixture carrier','000123'),'shipped','seller dispatches a verified order');
select is((select tracking_number from public.group_buy_v2_fulfillment where order_id='f5100000-0000-4000-8000-000000000001'),
 '000123','tracking retains leading zeros');
select is(private.group_buy_dispatch_formal_order_v2('f5100000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000001','Fixture carrier','000123'),'shipped','same dispatch request is replayable');
select throws_ok($q$select private.group_buy_dispatch_formal_order_v2('f5100000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000001','Fixture carrier','DIFFERENT')$q$,'P0001','group_buy_dispatch_request_mismatch','dispatch retry cannot alter tracking');
select is((select count(*) from private.group_buy_formal_dispatch_queue_v2('f2000000-0000-4000-8000-000000000002')),0::bigint,'shipped order leaves seller queue');
select throws_ok($q$select private.group_buy_confirm_formal_delivery_v2('f5100000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000004')$q$,'P0001','group_buy_formal_order_unavailable','seller cannot confirm buyer receipt');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is(private.group_buy_confirm_formal_delivery_v2('f5100000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000004'),'delivered','buyer confirms receipt');
select is(private.group_buy_confirm_formal_delivery_v2('f5100000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000004'),'delivered','receipt confirmation is replayable');
select ok(not has_function_privilege('authenticated','private.group_buy_formal_dispatch_queue_v2(uuid)','EXECUTE'),
 'formal recipient data is unavailable through client roles');
select * from finish();
rollback;
