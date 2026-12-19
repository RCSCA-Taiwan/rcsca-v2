begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(306);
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

insert into public.group_buy_v2_staff_permissions(user_id,permission)
select 'f1000000-0000-4000-8000-000000000003',permission
from unnest(array['review_refund','resolve_dispute','approve_settlement']) as roles(permission);
insert into public.group_buy_v2_settlements(proposal_id,version,eligible_order_count,gross_product_receipts)
values ('f2000000-0000-4000-8000-000000000002',1,0,0);
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000004","role":"authenticated"}',true);
select throws_ok($q$select private.group_buy_open_formal_dispute_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000001','Shipment arrived damaged')$q$,'P0001','group_buy_formal_order_unavailable','seller cannot open a buyer dispute');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select private.group_buy_open_formal_dispute_v2('f5100000-0000-4000-8000-000000000003','f4400000-0000-4000-8000-000000000001','Shipment arrived damaged')$q$,'P0001','group_buy_formal_order_unavailable','preview order cannot enter the formal dispute workflow');
select set_config('test.formal_dispute',private.group_buy_open_formal_dispute_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000001','Shipment arrived damaged')::text,true);
select is(private.group_buy_open_formal_dispute_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000001','Shipment arrived damaged'),current_setting('test.formal_dispute')::uuid,'same buyer dispute request is replayable');
select throws_ok($q$select private.group_buy_open_formal_dispute_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000001','Changed reason')$q$,'P0001','group_buy_dispute_request_mismatch','retry cannot change the dispute reason');
select throws_ok($q$select private.group_buy_open_formal_dispute_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000002','Shipment arrived damaged')$q$,'P0001','group_buy_dispute_already_open','one unresolved dispute per order');
select is((select status from public.group_buy_v2_settlements where proposal_id='f2000000-0000-4000-8000-000000000002' and version=1),
 'void','new dispute invalidates an existing settlement draft');
select ok(public.group_buy_v2_has_settlement_hold('f2000000-0000-4000-8000-000000000002'),'open dispute holds settlement');
select throws_ok($q$select private.group_buy_request_formal_refund_v2(current_setting('test.formal_dispute')::uuid,'f4400000-0000-4000-8000-000000000003',60,10,'Fixture review')$q$,'P0001','group_buy_refund_staff_required','buyer cannot reserve a refund');
select throws_ok($q$select private.group_buy_record_delivery_clearance_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000008','Carrier proof checked and applicable window elapsed')$q$,'P0001','group_buy_clearance_staff_required','buyer cannot certify the dispute window');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select throws_ok($q$select private.group_buy_record_delivery_clearance_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000008','Carrier proof checked and applicable window elapsed')$q$,'P0001','group_buy_delivery_clearance_held','open dispute blocks delivery clearance');
select set_config('test.formal_refund',private.group_buy_request_formal_refund_v2(current_setting('test.formal_dispute')::uuid,'f4400000-0000-4000-8000-000000000003',60,10,'Fixture review')::text,true);
select is(private.group_buy_request_formal_refund_v2(current_setting('test.formal_dispute')::uuid,'f4400000-0000-4000-8000-000000000003',60,10,'Fixture review'),current_setting('test.formal_refund')::uuid,'refund request retry returns the same record');
select throws_ok($q$select private.group_buy_request_formal_refund_v2(current_setting('test.formal_dispute')::uuid,'f4400000-0000-4000-8000-000000000004',21,0,'Fixture review')$q$,'P0001','Refund exceeds receipts','formal product refunds cannot exceed verified product receipts');
select throws_ok($q$select private.group_buy_request_formal_refund_v2(current_setting('test.formal_dispute')::uuid,'f4400000-0000-4000-8000-000000000004',0,11,'Fixture review')$q$,'P0001','Refund exceeds receipts','formal shipping refunds cannot exceed the separate shipping charge');
select throws_ok($q$select private.group_buy_resolve_formal_dispute_v2(current_setting('test.formal_dispute')::uuid,'Agreed partial refund recorded')$q$,'P0001','Pending refund','pending refund blocks dispute resolution');
create function pg_temp.request_preview_refund(p_product numeric default 10,p_shipping numeric default 1)
returns uuid language sql as $$
  select public.admin_request_group_buy_formal_refund_preview_v2(
    current_setting('test.formal_dispute')::uuid,'f4400000-0000-4000-8000-000000000004',
    p_product,p_shipping,'Fixture review');
$$;
set local role authenticated;
select throws_ok('select pg_temp.request_preview_refund()','P0001','group_buy_refund_staff_required',
 'funds role alone does not authorize refund request');
reset role;
insert into public.admin_roles(user_id,role_key) values ('f1000000-0000-4000-8000-000000000003','admin');
set local role authenticated;
select throws_ok('select pg_temp.request_preview_refund()','P0001','group_buy_formal_refund_request_closed',
 'refund intake is closed by default');
select is((select count(*) from public.admin_group_buy_refund_request_candidates_v2(0)),0::bigint,
 'ungated disputes are excluded from request list');
reset role;
insert into private.group_buy_formal_refund_request_preview_v2 values(current_setting('test.formal_dispute')::uuid);
set local role authenticated;
select is((select product_remaining from public.admin_group_buy_refund_request_candidates_v2(0)),20::numeric,
 'remaining merchandise excludes pending refund');
select is((select shipping_remaining from public.admin_group_buy_refund_request_candidates_v2(0)),10::numeric,
 'remaining shipping excludes pending shipping refund');
select throws_ok('select pg_temp.request_preview_refund(21,1)','P0001','Refund exceeds receipts',
 'refund request enforces merchandise limit');
select set_config('test.formal_later_refund',pg_temp.request_preview_refund()::text,true);
select is(pg_temp.request_preview_refund(),current_setting('test.formal_later_refund')::uuid,'request retries once');
select is((select review_enabled from public.admin_group_buy_formal_refund_queue_v2(0)
 where refund_id=current_setting('test.formal_later_refund')::uuid),true,'new request appears in refund review');
reset role;
select throws_ok($q$select private.group_buy_review_formal_refund_v2(current_setting('test.formal_refund')::uuid,'paid',60,'fixture-formal-refund-1','Fixture review')$q$,'P0001','group_buy_refund_amount_mismatch','recorded bank refund must match both components');
select ok(not has_function_privilege('anon','public.admin_group_buy_formal_refund_queue_v2(integer)','EXECUTE'),
 'anonymous users cannot read refund queue');
set local role authenticated;
select is((select review_enabled from public.admin_group_buy_formal_refund_queue_v2(0)
 where refund_id=current_setting('test.formal_refund')::uuid),false,'formal refund defaults to read-only');
select throws_ok($q$select public.admin_review_group_buy_formal_refund_preview_v2(
 current_setting('test.formal_refund')::uuid,'paid',70,'fixture-formal-refund-1','Fixture review',true)$q$,
 'P0001','group_buy_formal_refund_review_closed','no refund operation without explicit gate');
reset role;
insert into private.group_buy_formal_refund_preview_v2 values(current_setting('test.formal_refund')::uuid);
set local role authenticated;
select throws_ok($q$select public.admin_review_group_buy_formal_refund_preview_v2(
 current_setting('test.formal_refund')::uuid,'paid',70,'fixture-formal-refund-1','Fixture review',false)$q$,
 'P0001','group_buy_refund_transfer_confirmation_required','explicit bank transfer confirmation required');
select is((select count(*) from public.admin_group_buy_refund_preview_history_v2(0)
 where refund_id=current_setting('test.formal_refund')::uuid),0::bigint,'pending refund is excluded from history');
select throws_ok($q$select public.admin_review_group_buy_formal_refund_preview_v2(
 current_setting('test.formal_refund')::uuid,'paid',60,'fixture-formal-refund-1','Fixture review',true)$q$,
 'P0001','group_buy_refund_amount_mismatch','bank transfer must include agreed shipping refund');
select is(public.admin_review_group_buy_formal_refund_preview_v2(current_setting('test.formal_refund')::uuid,
 'paid',70,'fixture-formal-refund-1','Fixture review',true),'paid','gated review records one verified refund');
select is((select count(*) from public.admin_group_buy_formal_refund_queue_v2(0)
 where refund_id=current_setting('test.formal_refund')::uuid),0::bigint,'reviewed refund leaves the pending queue');
select is(public.admin_review_group_buy_formal_refund_preview_v2(current_setting('test.formal_refund')::uuid,
 'paid',70,'fixture-formal-refund-1','Fixture review',true),'paid','identical refund retry succeeds');
select results_eq(
 $q$select product_amount,shipping_amount,status,review_note,reference from public.admin_group_buy_refund_preview_history_v2(0)
 where refund_id=current_setting('test.formal_refund')::uuid$q$,
 $e$values (60::numeric,10::numeric,'paid'::text,'Fixture review'::text,'fixture-formal-refund-1'::text)$e$,
 'review history preserves the itemized paid receipt and verification');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000004","role":"authenticated"}',true);
select throws_ok('select public.admin_group_buy_formal_refund_queue_v2(0)','P0001',
 'group_buy_refund_staff_required','seller cannot read the refund queue');
select throws_ok('select public.admin_group_buy_refund_preview_history_v2(0)','P0001',
 'group_buy_refund_staff_required','seller cannot read reviewed refund evidence');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
reset role;
delete from public.admin_roles where user_id='f1000000-0000-4000-8000-000000000003' and role_key='admin';
select is(private.group_buy_review_formal_refund_v2(current_setting('test.formal_refund')::uuid,'paid',70,'fixture-formal-refund-1','Fixture review'),'paid','staff records a reconciled refund');
select is(private.group_buy_review_formal_refund_v2(current_setting('test.formal_refund')::uuid,'paid',70,'fixture-formal-refund-1','Fixture review'),'paid','repeating refund reconciliation is safe');
select throws_ok($q$select private.group_buy_review_formal_refund_v2(current_setting('test.formal_later_refund')::uuid,'paid',11,'fixture-formal-refund-1','Fixture review')$q$,
 '23505',null,'bank evidence cannot be used for a second refund');
insert into public.admin_roles(user_id,role_key) values ('f1000000-0000-4000-8000-000000000003','admin');
set local role authenticated;
select throws_ok($q$select public.admin_resolve_group_buy_formal_dispute_preview_v2(current_setting('test.formal_dispute')::uuid,'Agreed partial refund recorded')$q$,
 'P0001','group_buy_formal_dispute_preview_closed','dispute must be specifically enrolled for resolution preview');
reset role;
insert into private.group_buy_formal_dispute_resolution_preview_v2 values(current_setting('test.formal_dispute')::uuid);
set local role authenticated;
select is((select pending_refund from public.admin_group_buy_dispute_resolution_queue_v2(0)
 where dispute_id=current_setting('test.formal_dispute')::uuid),true,'enrolled dispute shows its pending refund');
select throws_ok($q$select public.admin_resolve_group_buy_formal_dispute_preview_v2(current_setting('test.formal_dispute')::uuid,'Agreed partial refund recorded')$q$,
 'P0001','Pending refund','server preserves pending refund hold');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select public.admin_resolve_group_buy_formal_dispute_preview_v2(current_setting('test.formal_dispute')::uuid,'Agreed partial refund recorded')$q$,
 'P0001','group_buy_dispute_staff_required','buyer cannot resolve a formal dispute');
select throws_ok('select public.admin_group_buy_dispute_resolution_history_v2(0)','P0001',
 'group_buy_dispute_staff_required','buyer cannot read resolved dispute evidence');
select throws_ok($q$select public.admin_group_buy_dispute_resolution_history_v3(0,'')$q$,'P0001',
 'group_buy_dispute_staff_required','buyer cannot use the resolved dispute lookup');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
reset role;
select is(private.group_buy_review_formal_refund_v2(current_setting('test.formal_later_refund')::uuid,'rejected',null,null,'Fixture review'),'rejected','unused refund can be rejected after review');
set local role authenticated;
reset role;
insert into private.group_buy_formal_refund_preview_v2 values(current_setting('test.formal_later_refund')::uuid) on conflict do nothing;
set local role authenticated;
select results_eq(
 $q$select status,reference from public.admin_group_buy_refund_preview_history_v2(0)
 where refund_id=current_setting('test.formal_later_refund')::uuid$q$,
 $e$values ('rejected'::text,null::text)$e$,'rejected refund history has no transfer reference');
select is((select refund_id from public.admin_group_buy_refund_preview_history_v3(0,'paid','')),
 current_setting('test.formal_refund')::uuid,'paid filter finds the completed refund before pagination');
select is((select status from public.admin_group_buy_refund_preview_history_v3(0,'all',upper(current_setting('test.formal_later_refund')))),
 'rejected','refund UUID lookup accepts uppercase');
select is((select refund_id from public.admin_group_buy_refund_preview_history_v3(0,'paid','f5100000-0000-4000-8000-000000000001')),
 current_setting('test.formal_refund')::uuid,'order lookup is scoped to the selected refund result');
select throws_ok($q$select public.admin_group_buy_refund_preview_history_v3(0,'all','abc')$q$,'P0001',
 'group_buy_refund_history_invalid_lookup','partial identifiers are rejected');
select is(public.admin_resolve_group_buy_formal_dispute_preview_v2(current_setting('test.formal_dispute')::uuid,'Agreed partial refund recorded'),
 current_setting('test.formal_dispute')::uuid,'authorized staff resolves the enrolled dispute');
select is(public.admin_resolve_group_buy_formal_dispute_preview_v2(current_setting('test.formal_dispute')::uuid,'Agreed partial refund recorded'),
 current_setting('test.formal_dispute')::uuid,'same staff and resolution can retry');
select is((select count(*) from public.admin_group_buy_dispute_resolution_queue_v2(0)
 where dispute_id=current_setting('test.formal_dispute')::uuid),0::bigint,'resolved disputes leave the queue');
select is((select resolution from public.admin_group_buy_dispute_resolution_history_v2(0)
 where dispute_id=current_setting('test.formal_dispute')::uuid),'Agreed partial refund recorded','history returns original resolution');
select ok((select resolved_at is not null from public.admin_group_buy_dispute_resolution_history_v2(0)
 where dispute_id=current_setting('test.formal_dispute')::uuid),'history returns original resolution timestamp');
select is((select count(*) from public.admin_group_buy_dispute_resolution_history_v2(1)),0::bigint,'history supports paging past the only enrolled case');
select throws_ok('select public.admin_group_buy_dispute_resolution_history_v2(-1)','P0001',
 'group_buy_dispute_invalid_page','resolution history rejects invalid offsets');
select is((select dispute_id from public.admin_group_buy_dispute_resolution_history_v3(0,upper(current_setting('test.formal_dispute')))),
 current_setting('test.formal_dispute')::uuid,'lookup accepts uppercase dispute identifiers');
select is((select dispute_id from public.admin_group_buy_dispute_resolution_history_v3(0,' f5100000-0000-4000-8000-000000000001 ')),
 current_setting('test.formal_dispute')::uuid,'lookup accepts the exact order identifier with surrounding spaces');
select is((select count(*) from public.admin_group_buy_dispute_resolution_history_v3(0,'00000000-0000-0000-0000-000000000000')),
 0::bigint,'unmatched identifiers return no resolved cases');
select throws_ok($q$select public.admin_group_buy_dispute_resolution_history_v3(0,'abc')$q$,'P0001',
 'group_buy_dispute_history_invalid_lookup','partial dispute and order identifiers are rejected');
reset role;
select is((select count(*) from public.audit_logs where action='group_buy_formal_dispute_preview_resolved_v2'
 and subject_id=current_setting('test.formal_dispute')),1::bigint,'the retry does not duplicate the resolution audit event');
delete from public.admin_roles where user_id='f1000000-0000-4000-8000-000000000003' and role_key='admin';
select ok(not public.group_buy_v2_has_settlement_hold('f2000000-0000-4000-8000-000000000002'),'settlement hold clears once dispute and refunds are reviewed');
select set_config('test.formal_clearance',private.group_buy_record_delivery_clearance_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000008','Carrier proof checked and applicable window elapsed')::text,true);
select is(private.group_buy_record_delivery_clearance_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000008','Carrier proof checked and applicable window elapsed'),current_setting('test.formal_clearance')::timestamptz,'same clearance retries without changing its time');
select throws_ok($q$select private.group_buy_record_delivery_clearance_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000008','Changed evidence')$q$,'P0001','group_buy_clearance_already_recorded','clearance evidence is immutable');
select is((select confirmed_by from private.group_buy_v2_delivery_clearances where order_id='f5100000-0000-4000-8000-000000000001'),
 'f1000000-0000-4000-8000-000000000003'::uuid,'delivery clearance identifies the staff reviewer');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is(private.group_buy_open_formal_dispute_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000001','Shipment arrived damaged'),current_setting('test.formal_dispute')::uuid,'a late network retry still returns the existing dispute');
select throws_ok($q$select private.group_buy_open_formal_dispute_v2('f5100000-0000-4000-8000-000000000001','f4400000-0000-4000-8000-000000000006','Shipment arrived damaged')$q$,'P0001','group_buy_dispute_window_closed','cleared order rejects a new dispute transaction');
select ok(not has_function_privilege('authenticated','private.group_buy_open_formal_dispute_v2(uuid,uuid,text)','EXECUTE')
 and not has_function_privilege('service_role','private.group_buy_review_formal_refund_v2(uuid,text,numeric,text,text)','EXECUTE'),
 'formal dispute and refund helpers remain internal');

select throws_ok($q$select private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')$q$,'P0001','group_buy_settlement_staff_required','buyer cannot access formal settlement data');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
insert into public.group_buy_proposals_v2(id,proposer_user_id,enterprise_id,proposer_category,required_reward_item_quantity,
 title,retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,scheduled_week,weekly_slot,status,fee_base_snapshot,fee_per_order_snapshot)
select 'f2000000-0000-4000-8000-000000000042',proposer_user_id,enterprise_id,proposer_category,required_reward_item_quantity,
 'Settlement review fixture',retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,scheduled_week,2,'open',2000,20
from public.group_buy_proposals_v2 where id='f2000000-0000-4000-8000-000000000002';
update public.group_buy_v2_orders set proposal_id='f2000000-0000-4000-8000-000000000042' where id in ('f5100000-0000-4000-8000-000000000001','f5100000-0000-4000-8000-000000000003');
select is((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'status'),'campaign_open','open campaign cannot produce a product payout estimate');
select ok((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'estimated_product_net') is null,'open campaign suppresses payout estimate');
update public.group_buy_proposals_v2 set status='closed' where id='f2000000-0000-4000-8000-000000000042';
select is((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'status'),'negative','fees exceeding product proceeds require review');
select is(((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'estimated_product_net'))::numeric,-2000::numeric,'negative product balance is shown without changing the ledger');
select is(((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'shipping_balance'))::numeric,10::numeric,'shipping receipts and refunds remain separate');
select is((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'verified_order_count'),'1','paid preview orders are excluded');
select is((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'eligible_order_count'),'1','partially refunded and cleared order counts once');
insert into public.admin_roles(user_id,role_key) values ('f1000000-0000-4000-8000-000000000003','admin');
select set_config('test.negative_proposal','f2000000-0000-4000-8000-000000000042',true);
select set_config('test.negative_review',public.admin_group_buy_formal_settlement_review_v2(current_setting('test.negative_proposal')::uuid)::text,true);
select throws_ok($q$select public.admin_record_group_buy_negative_balance_preview_v2(current_setting('test.negative_proposal')::uuid,current_setting('test.negative_review')::jsonb,'Fixture evidence')$q$,
 'P0001','group_buy_settlement_approval_preview_closed','negative review requires the preview gate');
insert into private.group_buy_settlement_approval_preview_campaigns_v2 values (current_setting('test.negative_proposal')::uuid);
select throws_ok($q$select public.admin_record_group_buy_negative_balance_preview_v2(current_setting('test.negative_proposal')::uuid,'{}','Fixture evidence')$q$,
 'P0001','group_buy_negative_balance_review_changed','negative review rejects stale review data');
select throws_ok($q$select public.admin_record_group_buy_negative_balance_preview_v2(current_setting('test.negative_proposal')::uuid,current_setting('test.negative_review')::jsonb,'  ')$q$,
 'P0001','group_buy_negative_balance_note_required','negative review requires evidence');
select set_config('test.negative_receipt',public.admin_record_group_buy_negative_balance_preview_v2(current_setting('test.negative_proposal')::uuid,
 current_setting('test.negative_review')::jsonb,'Fixture evidence')::text,true);
select is(public.admin_record_group_buy_negative_balance_preview_v2(current_setting('test.negative_proposal')::uuid,
 current_setting('test.negative_review')::jsonb,'Fixture evidence')::text,current_setting('test.negative_receipt'),'identical submission returns the original receipt');
select throws_ok($q$select public.admin_record_group_buy_negative_balance_preview_v2(current_setting('test.negative_proposal')::uuid,current_setting('test.negative_review')::jsonb,'Changed evidence')$q$,
 'P0001','group_buy_negative_balance_already_recorded','recorded evidence is immutable');
select is((select product_net from public.admin_group_buy_negative_balance_preview_v2(current_setting('test.negative_proposal')::uuid,
 current_setting('test.negative_review')::jsonb) where matches_current),-2000::numeric,'authorized staff sees the matching negative balance receipt');
select throws_ok($q$select public.admin_capture_group_buy_settlement_snapshot_v2(current_setting('test.negative_proposal')::uuid,gen_random_uuid(),current_setting('test.negative_review')::jsonb)$q$,
 'P0001','group_buy_settlement_snapshot_held','recording the evidence preserves the snapshot hold');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select public.admin_group_buy_negative_balance_preview_v2(current_setting('test.negative_proposal')::uuid,
 current_setting('test.negative_review')::jsonb)$q$,'P0001','group_buy_settlement_staff_required','buyer cannot read review evidence');
select throws_ok($q$select public.admin_record_group_buy_negative_balance_preview_v2(current_setting('test.negative_proposal')::uuid,
 current_setting('test.negative_review')::jsonb,'Fixture evidence')$q$,'P0001','group_buy_settlement_staff_required','buyer cannot record review evidence');
delete from private.group_buy_settlement_approval_preview_campaigns_v2 where proposal_id=current_setting('test.negative_proposal')::uuid;
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
delete from public.admin_roles where user_id='f1000000-0000-4000-8000-000000000003' and role_key='admin';

insert into public.group_buy_v2_orders(id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,
 expires_at,status,paid_at,verified_by,payment_reference,shipped_at,delivered_at,dispute_window_closed_at)
values ('f5100000-0000-4000-8000-000000000040','f2000000-0000-4000-8000-000000000042','f1000000-0000-4000-8000-000000000002','f4400000-0000-4000-8000-000000000020',
 30,80,100,now()+interval '1 hour','delivered',now()-interval '4 days','f1000000-0000-4000-8000-000000000003',
 'fixture-settlement-bank-2',now()-interval '3 days',now()-interval '1 day',now());
select is((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'status'),'held','a legacy timestamp without clearance evidence blocks settlement');
select is(private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->'held_orders'->0->>'reason','delivery_clearance_missing','staff can identify the blocking order condition');
update public.group_buy_v2_orders set dispute_window_closed_at=null where id='f5100000-0000-4000-8000-000000000040';
select set_config('test.preview_clearance_order','f5100000-0000-4000-8000-000000000040',true);
select throws_ok($q$select public.admin_record_group_buy_delivery_clearance_preview_v2(current_setting('test.preview_clearance_order')::uuid,
 'f4400000-0000-4000-8000-000000000021','Fixture evidence and dispute window verified',true)$q$,
 'P0001','group_buy_clearance_staff_required','settlement grant alone does not allow clearance preview');
insert into public.admin_roles(user_id,role_key) values ('f1000000-0000-4000-8000-000000000003','admin');
set local role authenticated;
select throws_ok($q$select public.admin_record_group_buy_delivery_clearance_preview_v2(current_setting('test.preview_clearance_order')::uuid,
 'f4400000-0000-4000-8000-000000000021','Fixture evidence and dispute window verified',true)$q$,
 'P0001','group_buy_delivery_clearance_preview_closed','order must be explicitly enrolled for clearance preview');
reset role;
insert into private.group_buy_delivery_clearance_preview_orders_v2 values (current_setting('test.preview_clearance_order')::uuid);
set local role authenticated;
select is(public.admin_group_buy_delivery_clearance_preview_orders_v2('f2000000-0000-4000-8000-000000000042'),
 array[current_setting('test.preview_clearance_order')::uuid],'eligible preview order is listed for the campaign');
select throws_ok($q$select public.admin_record_group_buy_delivery_clearance_preview_v2(current_setting('test.preview_clearance_order')::uuid,
 'f4400000-0000-4000-8000-000000000021','Fixture evidence and dispute window verified',false)$q$,
 'P0001','group_buy_clearance_confirmation_required','explicit confirmation is required');
select lives_ok($q$select set_config('test.preview_clearance_at',public.admin_record_group_buy_delivery_clearance_preview_v2(
 current_setting('test.preview_clearance_order')::uuid,'f4400000-0000-4000-8000-000000000021',
 'Fixture evidence and dispute window verified',true)::text,true)$q$,'authenticated settlement staff can record the clearance');
select is(public.admin_record_group_buy_delivery_clearance_preview_v2(current_setting('test.preview_clearance_order')::uuid,
 'f4400000-0000-4000-8000-000000000021','Fixture evidence and dispute window verified',true),
 current_setting('test.preview_clearance_at')::timestamptz,'identical retry preserves the recorded clearance');
select is(public.admin_group_buy_delivery_clearance_preview_orders_v2('f2000000-0000-4000-8000-000000000042'),
 array[]::uuid[],'completed clearance no longer appears as eligible');
select is((select evidence from public.admin_group_buy_delivery_clearance_history_v2('f2000000-0000-4000-8000-000000000042',0)
 where order_id=current_setting('test.preview_clearance_order')::uuid),'Fixture evidence and dispute window verified',
 'completed clearance remains available with its original evidence');
select is((select confirmed_at from public.admin_group_buy_delivery_clearance_history_v2('f2000000-0000-4000-8000-000000000042',0)
 where order_id=current_setting('test.preview_clearance_order')::uuid),current_setting('test.preview_clearance_at')::timestamptz,
 'history preserves original clearance timestamp across retries');
select is((select count(*) from public.admin_group_buy_delivery_clearance_history_v2('f2000000-0000-4000-8000-000000000002',0)
 where order_id=current_setting('test.preview_clearance_order')::uuid),0::bigint,'history stays scoped to the selected campaign');
select throws_ok($q$select public.admin_group_buy_delivery_clearance_history_v2('f2000000-0000-4000-8000-000000000042',-1)$q$,
 'P0001','group_buy_settlement_invalid_page','clearance history rejects a negative offset');
reset role;
delete from public.admin_roles where user_id='f1000000-0000-4000-8000-000000000003' and role_key='admin';
select is((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'status'),'estimated','closed campaign with cleared formal orders has a product estimate');
select is(((private.group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'estimated_product_net'))::numeric,380::numeric,'fees count orders and shipping never enters product proceeds');
select is((select count(*) from public.group_buy_v2_settlements where proposal_id='f2000000-0000-4000-8000-000000000042'),0::bigint,'read-only review creates no settlement');
select ok(not has_function_privilege('authenticated','private.group_buy_formal_settlement_review_v2(uuid)','EXECUTE'),
 'formal settlement review is unavailable to clients');

select ok(not has_function_privilege('anon','public.admin_group_buy_formal_settlement_review_v2(uuid)','EXECUTE')
 and not has_function_privilege('anon','public.admin_group_buy_formal_settlement_campaigns_v2(integer)','EXECUTE'),
 'anonymous clients cannot use the settlement endpoints');
set local role authenticated;
select throws_ok($q$select public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')$q$,'P0001','group_buy_settlement_staff_required','settlement staff without admin role cannot query the admin endpoint');
reset role;
insert into public.admin_roles(user_id,role_key) values ('f1000000-0000-4000-8000-000000000003','admin'),('f1000000-0000-4000-8000-000000000002','admin');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')$q$,'P0001','group_buy_settlement_staff_required','admin without settlement grant cannot read the estimate');
select throws_ok($q$select * from public.admin_group_buy_formal_settlement_campaigns_v2(0)$q$,
 'P0001','group_buy_settlement_staff_required','admin without settlement grant cannot list campaigns');
select throws_ok($q$select * from public.admin_group_buy_shipping_reconciliation_history_v2('f2000000-0000-4000-8000-000000000042',0)$q$,
 'P0001','group_buy_settlement_staff_required','admin without settlement grant cannot read shipping evidence');
select throws_ok($q$select public.admin_group_buy_delivery_clearance_history_v2('f2000000-0000-4000-8000-000000000042',0)$q$,
 'P0001','group_buy_settlement_staff_required','admin without settlement grant cannot read delivery evidence');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select is((select status from public.admin_group_buy_formal_settlement_campaigns_v2(0) where id='f2000000-0000-4000-8000-000000000042'),
 'closed','admin with settlement grant can find the closed campaign');
select throws_ok($q$select * from public.admin_group_buy_formal_settlement_campaigns_v2(-1)$q$,
 'P0001','group_buy_settlement_invalid_page','settlement list rejects an invalid offset');
select is(((public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042'))->>'estimated_product_net')::numeric,380::numeric,'admin endpoint returns the formal product estimate');
select is(public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'draft_readiness','shipping_unrecorded','estimate still needs independent shipping reconciliation');
select ok(not ((public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')) ?| array['shipping_address','recipient_phone','payment_reference']),
 'review exposes no address, phone or bank reference');
reset role;

select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000001',120,10,'Fixture bank ledger checked')$q$,'P0001','group_buy_settlement_staff_required','ordinary admin cannot record shipping evidence');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select throws_ok($q$select private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000002','f4700000-0000-4000-8000-000000000001',120,10,'Fixture bank ledger checked')$q$,'P0001','group_buy_shipping_reconciliation_held','open campaign cannot record shipping reconciliation');
select throws_ok($q$select private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000001',120,9,'Fixture bank ledger checked')$q$,'P0001','group_buy_shipping_reconciliation_amount_mismatch','shipping refund must match verified ledger');
select throws_ok($q$select private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000001',121,10,'Fixture bank ledger checked')$q$,'P0001','group_buy_shipping_reconciliation_amount_mismatch','shipping receipts must match verified ledger');
select throws_ok($q$select private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000001',120.001,10,'Fixture bank ledger checked')$q$,'P0001','group_buy_shipping_evidence_required','precision is limited to cents');
select set_config('test.shipping_reconciliation',private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000001',120,10,'Fixture bank ledger checked')::text,true);
select is(private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000001',120,10,'Fixture bank ledger checked'),current_setting('test.shipping_reconciliation')::uuid,'matching request safely reuses record');
select throws_ok($q$select private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000001',120,10,'Changed accounting note')$q$,'P0001','group_buy_shipping_reconciliation_request_mismatch','replay cannot alter accounting evidence');
select is((select gross_shipping_amount-refunded_shipping_amount from private.group_buy_v2_shipping_reconciliations
 where id=current_setting('test.shipping_reconciliation')::uuid),110::numeric,'shipping reconciliation records independent balance');
select is((select count(*) from public.group_buy_v2_settlements where proposal_id='f2000000-0000-4000-8000-000000000042'),0::bigint,
 'shipping reconciliation creates no payout or settlement');
select ok(not has_function_privilege('authenticated','private.group_buy_record_shipping_reconciliation_v2(uuid,uuid,numeric,numeric,text)','EXECUTE'),
 'shipping reconciliation remains internal');
set local role authenticated;
select is((public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')
 ->'shipping_reconciliation'->>'matches_current_review')::boolean,true,'latest reconciliation matches verified totals');
select is((public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')
 ->'shipping_reconciliation'->>'refunded')::numeric,10::numeric,'recorded shipping refund is visible separately');
select is(public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'draft_readiness','ready','estimate with matching shipping can prepare draft');
select is(public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000002')->>'draft_readiness','campaign_open','open campaign is not ready');
select ok(not (public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')
 ->'shipping_reconciliation' ?| array['evidence','recorded_by','request_id']),'receipt omits private evidence and identities');
reset role;
select set_config('test.formal_snapshot',private.group_buy_capture_formal_settlement_snapshot_v2(
 'f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000005')::text,true);
select is((select review->>'estimated_product_net' from private.group_buy_v2_formal_settlement_snapshots
 where id=current_setting('test.formal_snapshot')::uuid)::numeric,380::numeric,'snapshot preserves product net separately');
select is((select shipping_reconciliation_id from private.group_buy_v2_formal_settlement_snapshots
 where id=current_setting('test.formal_snapshot')::uuid),current_setting('test.shipping_reconciliation')::uuid,
 'snapshot identifies the exact shipping reconciliation reviewed');
select ok((public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->'settlement_snapshot'->>'matches_current_review')::boolean,'new snapshot agrees with current settlement review');
insert into private.group_buy_v2_shipping_reconciliations(proposal_id,request_id,gross_shipping_amount,refunded_shipping_amount,evidence,recorded_by)
values ('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000002',120,11,
 'Fixture historic totals differ','f1000000-0000-4000-8000-000000000003');
set local role authenticated;
select is((public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')
 ->'shipping_reconciliation'->>'matches_current_review')::boolean,false,'latest divergent record is marked for review');
select is(public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->>'draft_readiness','shipping_stale','stale shipping blocks draft preparation');
reset role;
select ok(not has_function_privilege('anon','public.admin_record_group_buy_shipping_reconciliation_v2(uuid,uuid,numeric,numeric,text)','EXECUTE'),
 'anon cannot record shipping reconciliation');
select ok(not has_function_privilege('anon','public.admin_group_buy_shipping_reconciliation_history_v2(uuid,integer)','EXECUTE'),
 'anonymous clients cannot read shipping evidence');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.admin_record_group_buy_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000001',120,10,'Fixture bank ledger checked')$q$,
 'P0001','group_buy_settlement_staff_required','admin without settlement permission cannot post');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select is(public.admin_record_group_buy_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000001',120,10,'Fixture bank ledger checked'),
 current_setting('test.shipping_reconciliation')::uuid,'authorized endpoint replays the existing record');
reset role;
select ok(not has_function_privilege('anon','public.admin_group_buy_shipping_orders_v2(uuid,integer)','EXECUTE'),
 'anonymous clients cannot read order-level shipping');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.admin_group_buy_shipping_orders_v2('f2000000-0000-4000-8000-000000000042',0)$q$,
 'P0001','group_buy_settlement_staff_required','admin without settlement grant cannot read shipping breakdown');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select results_eq(
 $q$select received,refunded,balance from public.admin_group_buy_shipping_orders_v2('f2000000-0000-4000-8000-000000000042',0)
 order by order_id$q$,
 $expected$values (20::numeric,10::numeric,10::numeric),(100::numeric,0::numeric,100::numeric)$expected$,
 'shipping breakdown sums verified formal rows and omits the preview order');
select is((select count(*) from public.admin_group_buy_shipping_orders_v2('f2000000-0000-4000-8000-000000000042',1000)),
 0::bigint,'past final page returns no rows');
select throws_ok($q$select public.admin_group_buy_shipping_orders_v2('f2000000-0000-4000-8000-000000000042',-1)$q$,
 'P0001','group_buy_settlement_invalid_page','negative offset is rejected');
reset role;
select is(private.group_buy_capture_formal_settlement_snapshot_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000005'),
 current_setting('test.formal_snapshot')::uuid,'retry returns original snapshot after shipping changes');
select throws_ok($q$select private.group_buy_capture_formal_settlement_snapshot_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000006')$q$,'P0001','group_buy_settlement_snapshot_held','stale shipping blocks a fresh snapshot');
select is((select count(*) from public.group_buy_v2_settlements where proposal_id='f2000000-0000-4000-8000-000000000042'),
 0::bigint,'snapshot never creates an operational settlement or payout');
select ok(not has_function_privilege('authenticated','private.group_buy_capture_formal_settlement_snapshot_v2(uuid,uuid)','EXECUTE')
 and not has_table_privilege('authenticated','private.group_buy_v2_formal_settlement_snapshots','SELECT'),
 'snapshot stays internal');
select is((public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->'settlement_snapshot'->>'matches_current_review')::boolean,false,'shipping change makes the snapshot stale');
select is((public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->'settlement_snapshot'->>'product_net')::numeric,380::numeric,'stale snapshot retains the original product total');
select set_config('test.previous_review',public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')::text,true);
select private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000007',120,10,'Verified shipping again');
set local role authenticated;
select throws_ok($q$select public.admin_capture_group_buy_settlement_snapshot_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000008',current_setting('test.previous_review')::jsonb)$q$,
 'P0001','group_buy_settlement_snapshot_review_changed','stale review cannot save after shipping reconciliation changes');
select is((select evidence from public.admin_group_buy_shipping_reconciliation_history_v2('f2000000-0000-4000-8000-000000000042',0) limit 1),
 'Verified shipping again','shipping history puts the most recent evidence first');
select is((select id from public.admin_group_buy_shipping_reconciliation_history_v2('f2000000-0000-4000-8000-000000000042',2) limit 1),
 current_setting('test.shipping_reconciliation')::uuid,'shipping history can retrieve the original reconciliation');
select is((select count(*) from public.admin_group_buy_shipping_reconciliation_history_v2('f2000000-0000-4000-8000-000000000002',0)),
 0::bigint,'shipping evidence stays scoped to the selected campaign');
select throws_ok($q$select * from public.admin_group_buy_shipping_reconciliation_history_v2('f2000000-0000-4000-8000-000000000042',-1)$q$,
 'P0001','group_buy_settlement_invalid_page','shipping history rejects invalid offsets');
select set_config('test.second_formal_snapshot',public.admin_capture_group_buy_settlement_snapshot_v2(
 'f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000008',public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042'))::text,true);
reset role;
select is(public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')
 ->'settlement_snapshot'->>'id',current_setting('test.second_formal_snapshot'),'latest snapshot is shown separately');
select results_eq(
 $q$select item->>'id',(item->>'product_net')::numeric from jsonb_array_elements(
 public.admin_group_buy_formal_settlement_review_v2('f2000000-0000-4000-8000-000000000042')->'prior_settlement_snapshots') item$q$,
 $expected$values (current_setting('test.formal_snapshot'),380::numeric)$expected$,
 'previous snapshot remains visible with its original amount');
set local role authenticated;
select is((public.admin_group_buy_snapshot_breakdown_v2('f2000000-0000-4000-8000-000000000042',current_setting('test.formal_snapshot')::uuid)->>'gross_shipping_receipts')::numeric,
 120::numeric,'historical breakdown returns saved shipping receipts');
select is(public.admin_group_buy_snapshot_breakdown_v2('f2000000-0000-4000-8000-000000000042',current_setting('test.formal_snapshot')::uuid)
 ->'shipping_reconciliation'->>'evidence','Fixture bank ledger checked','historical snapshot retains its original shipping evidence');
select is(public.admin_group_buy_snapshot_breakdown_v2('f2000000-0000-4000-8000-000000000042',current_setting('test.second_formal_snapshot')::uuid)
 ->'shipping_reconciliation'->>'evidence','Verified shipping again','new snapshot has its own shipping evidence');
select is(public.admin_group_buy_snapshot_breakdown_v2(gen_random_uuid(),current_setting('test.formal_snapshot')::uuid),
 null::jsonb,'breakdown requires the snapshot to belong to the selected campaign');
select is(public.admin_capture_group_buy_settlement_snapshot_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000008','{}'::jsonb),
 current_setting('test.second_formal_snapshot')::uuid,'authenticated settlement staff can retry the saved snapshot through the admin RPC');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select public.admin_capture_group_buy_settlement_snapshot_v2('f2000000-0000-4000-8000-000000000042','f4700000-0000-4000-8000-000000000008','{}'::jsonb)$q$,
 'P0001','group_buy_settlement_staff_required','unprivileged caller cannot retrieve a snapshot by retrying');
select throws_ok($q$select public.admin_group_buy_snapshot_breakdown_v2('f2000000-0000-4000-8000-000000000042',current_setting('test.formal_snapshot')::uuid)$q$,
 'P0001','group_buy_settlement_staff_required','unprivileged member cannot read saved amounts');
reset role;
select ok(not has_function_privilege('anon','public.admin_group_buy_formal_payment_queue_v2(text,integer)','EXECUTE'),
 'anonymous users cannot query the formal payment queue');
insert into public.group_buy_v2_payment_reports(order_id,request_id,reported_amount,transferred_at,account_suffix)
 values('f5100000-0000-4000-8000-000000000003','f4100000-0000-4000-8000-000000000097',100,now(),'77777');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select * from public.admin_group_buy_formal_payment_queue_v2('all',0)$q$,
 'P0001','group_buy_payment_staff_required','admin without payment permission cannot list bank report details');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select throws_ok($q$select * from public.admin_group_buy_formal_payment_queue_v2('bad',0)$q$,
 'P0001','group_buy_payment_invalid_page','invalid review filter is rejected');
select is((select review_state from public.admin_group_buy_formal_payment_queue_v2('all',0)
 where report_id=current_setting('test.formal_payment_corrected')::uuid),'exception','expired reservation remains visible for exception review');
select is((select expected_amount from public.admin_group_buy_formal_payment_queue_v2('exception',0)
 where report_id=current_setting('test.formal_payment_corrected')::uuid),100::numeric,'trusted amount includes the original shipping fee');
select is((select count(*) from public.admin_group_buy_formal_payment_queue_v2('pending',0)
 where report_id=current_setting('test.formal_payment_corrected')::uuid),0::bigint,'expired report is excluded from routine review');
select is((select count(*) from public.admin_group_buy_formal_payment_queue_v2('all',0)
 where report_id=current_setting('test.formal_payment_report')::uuid or account_suffix='77777'),
 0::bigint,'decided and preview reports are excluded');
reset role;
select is((select status from public.group_buy_v2_orders where id='f5100000-0000-4000-8000-000000000002'),
 'reserved','queue reads do not post payment or change the order');
insert into public.group_buy_v2_orders(id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at)
values ('f5100000-0000-4000-8000-000000000004','f2000000-0000-4000-8000-000000000002',
 'f1000000-0000-4000-8000-000000000002','f3100000-0000-4000-8000-000000000004',1,80,20,now()+interval '1 hour');
insert into public.group_buy_v2_payment_reports(id,order_id,request_id,reported_amount,transferred_at,account_suffix)
values ('f4100000-0000-4000-8000-000000000098','f5100000-0000-4000-8000-000000000004',
 'f4100000-0000-4000-8000-000000000099',100,now(),'55555');
create function pg_temp.review_formal_report(
 p_report uuid default 'f4100000-0000-4000-8000-000000000098',
 p_amount numeric default 100,p_reference text default 'isolated-bank-verified',
 p_confirmed boolean default true,p_decision text default 'verified',p_note text default null
) returns text language sql as $$
 select public.admin_review_group_buy_formal_payment_preview_v2(
   p_report,'f4100000-0000-4000-8000-000000000100',p_decision,p_amount,p_reference,p_note,p_confirmed);
$$;
select ok(not has_function_privilege('anon','public.admin_review_group_buy_formal_payment_preview_v2(uuid,uuid,text,numeric,text,text,boolean)','EXECUTE'),
 'anonymous accounts cannot review formal-shaped payment reports');
select ok(not has_table_privilege('authenticated','private.group_buy_formal_payment_preview_reports_v2','INSERT'),
 'authenticated accounts cannot enable payment review');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select pg_temp.review_formal_report()','P0001','group_buy_formal_payment_review_closed',
 'formal payment review is closed by default');
select is((select review_enabled from public.admin_group_buy_formal_payment_queue_v3('pending',0) where account_suffix='55555'),
 false,'unlisted formal report stays read-only');
reset role;
insert into private.group_buy_formal_payment_preview_reports_v2(report_id)
values ('f4100000-0000-4000-8000-000000000098'),(current_setting('test.formal_payment_corrected')::uuid);
insert into public.group_buy_v2_staff_permissions(user_id,permission)
values ('f1000000-0000-4000-8000-000000000004','verify_payment');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000004","role":"authenticated"}',true);
select throws_ok('select pg_temp.review_formal_report()','P0001','group_buy_payment_staff_required','payment grant without admin role cannot review');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok('select pg_temp.review_formal_report()','P0001','group_buy_payment_staff_required','admin without payment grant cannot review');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select is((select review_enabled from public.admin_group_buy_formal_payment_queue_v3('pending',0) where account_suffix='55555'),
 true,'explicit grant makes the pending fixture operable');
select throws_ok('select pg_temp.review_formal_report(p_confirmed=>false)','P0001','group_buy_payment_bank_confirmation_required',
 'bank confirmation is required');
select throws_ok('select pg_temp.review_formal_report(p_amount=>80)','P0001','group_buy_payment_amount_mismatch',
 'bank amount must include shipping');
select throws_ok($q$select pg_temp.review_formal_report(p_report=>current_setting('test.formal_payment_corrected')::uuid)$q$,
 'P0001','group_buy_payment_requires_exception_review','expired report cannot confirm payment');
select is(pg_temp.review_formal_report(),'verified','authorized reviewer records bank payment');
select is(pg_temp.review_formal_report(),'verified','same decision can safely retry');
select is(pg_temp.review_formal_report(p_report=>current_setting('test.formal_payment_corrected')::uuid,
 p_decision=>'rejected',p_amount=>null,p_reference=>null,p_note=>'Confirmed incorrect report'),'rejected',
 'authorized reviewer can return an incorrect exception report');
reset role;
select is((select count(*) from public.group_buy_v2_order_events
 where order_id='f5100000-0000-4000-8000-000000000004' and event='bank_verified'),1::bigint,
 'bank verification marks payment once');
create function pg_temp.approve_preview(p_snapshot text default current_setting('test.second_formal_snapshot'),p_note text default 'Checked agreed amounts')
returns uuid language sql as $$
 select public.admin_approve_group_buy_settlement_preview_v2('f2000000-0000-4000-8000-000000000042',p_snapshot::uuid,p_note);
$$;
select ok(not has_function_privilege('anon','public.admin_approve_group_buy_settlement_preview_v2(uuid,uuid,text)','EXECUTE'),
 'anonymous accounts cannot approve snapshots');
set local role authenticated;
select throws_ok('select pg_temp.approve_preview()','P0001','group_buy_settlement_approval_preview_closed',
 'approval disabled by default even for settlement staff');
select is((select count(*) from public.admin_group_buy_agreed_deduction_preview_v2('f2000000-0000-4000-8000-000000000042',0)),
 0::bigint,'deduction preview is disabled by default');
reset role;
insert into private.group_buy_settlement_approval_preview_campaigns_v2 values ('f2000000-0000-4000-8000-000000000042');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok('select pg_temp.approve_preview()','P0001','group_buy_settlement_staff_required','admin without grant cannot approve');
select throws_ok($q$select public.admin_group_buy_agreed_deduction_preview_v2('f2000000-0000-4000-8000-000000000042',20)$q$,
 'P0001','group_buy_settlement_staff_required','ordinary admins cannot read deduction estimates');
select throws_ok($q$select public.admin_group_buy_agreed_deduction_evidence_history_v2('f2000000-0000-4000-8000-000000000042',0)$q$,
 'P0001','group_buy_settlement_staff_required','ordinary admins cannot read deduction agreement history');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select throws_ok($q$select pg_temp.approve_preview(current_setting('test.formal_snapshot'))$q$,
 'P0001','group_buy_settlement_approval_snapshot_stale','superseded snapshot cannot be approved');
select results_eq(
 $q$select net_after_deduction,shipping_balance,held from public.admin_group_buy_agreed_deduction_preview_v2('f2000000-0000-4000-8000-000000000042',20.50)$q$,
 $expected$values (359.50::numeric,110::numeric,false)$expected$,'only the product balance is reduced');
select results_eq(
 $q$select net_after_deduction,held from public.admin_group_buy_agreed_deduction_preview_v2('f2000000-0000-4000-8000-000000000042',380)$q$,
 $expected$values (0::numeric,false)$expected$,'exact deduction produces a zero estimate');
select results_eq(
 $q$select net_after_deduction,held from public.admin_group_buy_agreed_deduction_preview_v2('f2000000-0000-4000-8000-000000000042',380.01)$q$,
 $expected$values (-0.01::numeric,true)$expected$,'negative balance is marked as held');
select throws_ok($q$select public.admin_group_buy_agreed_deduction_preview_v2('f2000000-0000-4000-8000-000000000042',0.001)$q$,
 'P0001','group_buy_agreed_deduction_invalid_amount','deductions with fractional cents are rejected');
select throws_ok($q$select public.admin_record_group_buy_agreed_deduction_evidence_preview_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000079',20.50,381,110,'Fixture prior agreement')$q$,
 'P0001','group_buy_agreed_deduction_estimate_changed','stale product net cannot be recorded');
select throws_ok($q$select public.admin_record_group_buy_agreed_deduction_evidence_preview_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000079',20.50,380,110,'  ')$q$,
 'P0001','group_buy_agreed_deduction_evidence_required','prior agreement evidence is required');
select is(public.admin_record_group_buy_agreed_deduction_evidence_preview_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000079',20.50,380,110,'Fixture prior agreement'),
 'f4700000-0000-4000-8000-000000000079'::uuid,'staff can preserve the estimate and evidence');
select is(public.admin_record_group_buy_agreed_deduction_evidence_preview_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000079',20.50,380,110,'Fixture prior agreement'),
 'f4700000-0000-4000-8000-000000000079'::uuid,'identical retry returns the same receipt');
select throws_ok($q$select public.admin_record_group_buy_agreed_deduction_evidence_preview_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000079',20.50,380,110,'Changed agreement')$q$,
 'P0001','group_buy_agreed_deduction_request_mismatch','retry cannot modify saved evidence');
select results_eq(
 $q$select net_after_deduction,shipping_balance,evidence from public.admin_group_buy_agreed_deduction_evidence_preview_v2('f2000000-0000-4000-8000-000000000042')$q$,
 $expected$values (359.50::numeric,110::numeric,'Fixture prior agreement'::text)$expected$,'stored amounts and evidence are visible in the receipt');
select public.admin_record_group_buy_agreed_deduction_evidence_preview_v2('f2000000-0000-4000-8000-000000000042',
 'f4700000-0000-4000-8000-000000000080',380.01,380,110,'Fixture later agreement');
select is((select evidence from public.admin_group_buy_agreed_deduction_evidence_history_v2('f2000000-0000-4000-8000-000000000042',0) limit 1),
 'Fixture later agreement','history shows the most recent agreement first');
select results_eq(
 $q$select net_after_deduction,shipping_balance,evidence from public.admin_group_buy_agreed_deduction_evidence_history_v2('f2000000-0000-4000-8000-000000000042',1)$q$,
 $expected$values (359.50::numeric,110::numeric,'Fixture prior agreement'::text)$expected$,'history preserves the earlier amounts and agreement');
select is((select count(*) from public.admin_group_buy_agreed_deduction_evidence_history_v2('f2000000-0000-4000-8000-000000000042',2)),
 0::bigint,'history supports paging past the enrolled records');
select is((select count(*) from public.admin_group_buy_agreed_deduction_evidence_history_v2('f2000000-0000-4000-8000-000000000002',0)),
 0::bigint,'history stays scoped to the selected campaign');
select throws_ok($q$select public.admin_group_buy_agreed_deduction_evidence_history_v2('f2000000-0000-4000-8000-000000000042',-1)$q$,
 'P0001','group_buy_settlement_invalid_page','deduction history rejects invalid offsets');
select throws_ok($q$select public.admin_link_group_buy_deduction_snapshot_preview_v2('f2000000-0000-4000-8000-000000000042',
 current_setting('test.formal_snapshot')::uuid,'f4700000-0000-4000-8000-000000000079')$q$,
 'P0001','group_buy_settlement_approval_snapshot_stale','an older snapshot cannot receive an evidence link');
select throws_ok($q$select public.admin_link_group_buy_deduction_snapshot_preview_v2('f2000000-0000-4000-8000-000000000042',
 current_setting('test.second_formal_snapshot')::uuid,gen_random_uuid())$q$,
 'P0001','group_buy_deduction_snapshot_amount_mismatch','an unknown evidence record cannot be linked');
select is(public.admin_link_group_buy_deduction_snapshot_preview_v2('f2000000-0000-4000-8000-000000000042',
 current_setting('test.second_formal_snapshot')::uuid,'f4700000-0000-4000-8000-000000000079'),
 'f4700000-0000-4000-8000-000000000079'::uuid,'current snapshot can reference matching evidence');
select is(public.admin_link_group_buy_deduction_snapshot_preview_v2('f2000000-0000-4000-8000-000000000042',
 current_setting('test.second_formal_snapshot')::uuid,'f4700000-0000-4000-8000-000000000079'),
 'f4700000-0000-4000-8000-000000000079'::uuid,'identical snapshot link retries safely');
select throws_ok($q$select public.admin_link_group_buy_deduction_snapshot_preview_v2('f2000000-0000-4000-8000-000000000042',
 current_setting('test.second_formal_snapshot')::uuid,'f4700000-0000-4000-8000-000000000080')$q$,
 'P0001','group_buy_deduction_snapshot_already_linked','an existing evidence link cannot be overwritten');
select is(public.admin_group_buy_deduction_snapshot_link_preview_v2('f2000000-0000-4000-8000-000000000042',
 current_setting('test.second_formal_snapshot')::uuid),'f4700000-0000-4000-8000-000000000079'::uuid,'the original evidence link is retrievable');
select is(public.admin_group_buy_snapshot_deduction_evidence_v2('f2000000-0000-4000-8000-000000000042',
 current_setting('test.second_formal_snapshot')::uuid)->>'evidence','Fixture prior agreement','snapshot readback uses the linked agreement rather than the latest one');
select is(public.admin_group_buy_snapshot_deduction_evidence_v2('f2000000-0000-4000-8000-000000000042',
 current_setting('test.formal_snapshot')::uuid),null::jsonb,'unlinked snapshot returns no deduction');
select is(public.admin_group_buy_snapshot_deduction_evidence_v2('f2000000-0000-4000-8000-000000000002',
 current_setting('test.second_formal_snapshot')::uuid),null::jsonb,'deduction readback is scoped to the selected campaign');
select is(pg_temp.approve_preview(),current_setting('test.second_formal_snapshot')::uuid,'staff approves the current review');
select is(pg_temp.approve_preview(),current_setting('test.second_formal_snapshot')::uuid,'identical approval retries');
select throws_ok($q$select pg_temp.approve_preview(p_note=>'Different note')$q$,
 'P0001','group_buy_settlement_preview_already_approved','approval evidence is immutable');
select is((select note from public.admin_group_buy_settlement_approval_preview_v2(
 'f2000000-0000-4000-8000-000000000042',current_setting('test.second_formal_snapshot')::uuid)),
 'Checked agreed amounts','approval evidence can be reloaded');
reset role;
select is((select count(*) from public.group_buy_v2_settlements where proposal_id='f2000000-0000-4000-8000-000000000042'),
 0::bigint,'approval preview creates no operational settlement');
create function pg_temp.confirm_payout_preview(p_amount numeric default 359.50,p_reference text default 'TEST-payout-01')
returns uuid language sql as $$
 select public.admin_confirm_group_buy_payout_preview_v2('f2000000-0000-4000-8000-000000000042',
  current_setting('test.second_formal_snapshot')::uuid,p_amount,p_reference);
$$;
select ok(not has_function_privilege('anon','public.admin_confirm_group_buy_payout_preview_v2(uuid,uuid,numeric,text)','EXECUTE'),
 'anonymous accounts cannot record payout');
set local role authenticated;
select throws_ok('select pg_temp.confirm_payout_preview()','P0001','group_buy_payout_staff_required','approval grant alone cannot confirm payout');
reset role;
insert into public.group_buy_v2_staff_permissions(user_id,permission)
values('f1000000-0000-4000-8000-000000000003','confirm_payout');
set local role authenticated;
select throws_ok($q$select pg_temp.confirm_payout_preview(p_reference=>'real-bank-ref')$q$,'P0001',
 'group_buy_payout_preview_invalid_evidence','only synthetic references are accepted');
select throws_ok('select pg_temp.confirm_payout_preview(500)','P0001','group_buy_payout_preview_amount_mismatch',
 'shipping is excluded from product payout');
select throws_ok('select pg_temp.confirm_payout_preview(380)','P0001','group_buy_payout_preview_amount_mismatch',
 'payout cannot ignore the linked deduction');
select is((select expected_payout_amount from public.admin_group_buy_settlement_approval_preview_v4(
 'f2000000-0000-4000-8000-000000000042',current_setting('test.second_formal_snapshot')::uuid)),359.50::numeric,
 'the approval receipt shows the net amount after deduction');
select is(pg_temp.confirm_payout_preview(),current_setting('test.second_formal_snapshot')::uuid,'staff confirms approved payout');
select is(pg_temp.confirm_payout_preview(),current_setting('test.second_formal_snapshot')::uuid,'retry returns the original payout');
select throws_ok($q$select pg_temp.confirm_payout_preview(p_reference=>'TEST-other')$q$,'P0001',
 'group_buy_payout_preview_already_confirmed','same campaign cannot be confirmed twice');
select is((select payout_reference from public.admin_group_buy_settlement_approval_preview_v3(
 'f2000000-0000-4000-8000-000000000042',current_setting('test.second_formal_snapshot')::uuid)),
 'TEST-payout-01','confirmation can be reloaded');
reset role;
select is((select count(*) from public.group_buy_v2_settlements where proposal_id='f2000000-0000-4000-8000-000000000042'),
 0::bigint,'confirmation stays outside operational settlement');
insert into public.group_buy_proposals_v2(
 id,proposer_user_id,title,retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,
 scheduled_week,weekly_slot,status,proposer_category,required_reward_item_quantity,fee_base_snapshot,fee_per_order_snapshot
) values ('f2000000-0000-4000-8000-000000000090','f1000000-0000-4000-8000-000000000002','Zero fixture',100,50,50,
 'fixture','fixture','2099-06-01',1,'closed','individual_member',2,1000,0);
insert into public.group_buy_v2_orders(
 id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,status,
 paid_at,verified_by,payment_reference,shipped_at,delivered_at
) values ('f5100000-0000-4000-8000-000000000090','f2000000-0000-4000-8000-000000000090',
 'f1000000-0000-4000-8000-000000000002',gen_random_uuid(),21,50,120,now()+interval '1 hour','delivered',
 now()-interval '4 days','f1000000-0000-4000-8000-000000000003','fixture-zero-bank',now()-interval '3 days',now()-interval '1 day');
insert into private.group_buy_settlement_approval_preview_campaigns_v2 values ('f2000000-0000-4000-8000-000000000090');
select private.group_buy_record_delivery_clearance_v2('f5100000-0000-4000-8000-000000000090',gen_random_uuid(),'Fixture clearance');
select private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000090',gen_random_uuid(),120,0,'Fixture shipping');
select set_config('test.zero_snapshot',private.group_buy_capture_formal_settlement_snapshot_v2(
 'f2000000-0000-4000-8000-000000000090',gen_random_uuid())::text,true);
create function pg_temp.close_zero_preview(p_reference text default null) returns uuid language sql as $$
 select public.admin_confirm_group_buy_payout_preview_v2('f2000000-0000-4000-8000-000000000090',
  current_setting('test.zero_snapshot')::uuid,0,p_reference);
$$;
set local role authenticated;
select throws_ok('select pg_temp.close_zero_preview()','P0001','group_buy_payout_preview_requires_approval','zero merchandise requires approval');
select set_config('test.zero_deduction',public.admin_record_group_buy_agreed_deduction_evidence_preview_v2(
 'f2000000-0000-4000-8000-000000000090',gen_random_uuid(),50,50,120,'Fixture deduction makes payout zero')::text,true);
select public.admin_link_group_buy_deduction_snapshot_preview_v2('f2000000-0000-4000-8000-000000000090',
 current_setting('test.zero_snapshot')::uuid,current_setting('test.zero_deduction')::uuid);
select public.admin_approve_group_buy_settlement_preview_v2('f2000000-0000-4000-8000-000000000090',
 current_setting('test.zero_snapshot')::uuid,'Fixture zero approval');
select throws_ok($q$select pg_temp.close_zero_preview('TEST-incorrect')$q$,'P0001','group_buy_payout_preview_invalid_evidence',
 'zero merchandise cannot carry a bank reference');
select is(pg_temp.close_zero_preview(),current_setting('test.zero_snapshot')::uuid,'zero closes despite separate shipping balance');
select is(pg_temp.close_zero_preview(),current_setting('test.zero_snapshot')::uuid,'zero close can retry');
reset role;
select is((select count(*) from private.group_buy_payout_confirmation_previews_v2
 where snapshot_id=current_setting('test.zero_snapshot')::uuid and amount=0 and reference is null),1::bigint,
 'zero close records no bank reference');
select is((select count(*) from public.group_buy_v2_settlements where proposal_id='f2000000-0000-4000-8000-000000000090'),
 0::bigint,'zero close stays outside operational settlement');
set local role authenticated;
select results_eq($q$select amount,reference from public.admin_group_buy_payout_preview_register_v2(0)$q$,
 $e$values (0::numeric,null::text),(359.50::numeric,'TEST-payout-01'::text)$e$,
 'confirmed zero and positive receipts are listed newest first');
select is((select count(*) from public.admin_group_buy_payout_preview_register_v2(2)),0::bigint,
 'register supports paging past the confirmed receipts');
select results_eq($q$select snapshot_id,product_net,shipping_balance,amount
 from public.admin_group_buy_payout_preview_register_v3(1)$q$,
 $e$select current_setting('test.second_formal_snapshot')::uuid,380::numeric,110::numeric,359.50::numeric$e$,
 'register binds the original snapshot amounts and confirmed payout');
select is((select snapshot_id from public.admin_group_buy_payout_preview_register_v4(0,'positive','')),
 current_setting('test.second_formal_snapshot')::uuid,'positive filter excludes the newer zero receipt before paging');
select is((select snapshot_id from public.admin_group_buy_payout_preview_register_v4(0,'zero','')),
 current_setting('test.zero_snapshot')::uuid,'zero filter returns the closed receipt');
select is((select reference from public.admin_group_buy_payout_preview_register_v4(0,'all',upper(current_setting('test.second_formal_snapshot')))),
 'TEST-payout-01','snapshot lookup accepts uppercase UUIDs');
select is((select count(*) from public.admin_group_buy_payout_preview_register_v4(0,'all','TEST-payout')),
 0::bigint,'test transfer lookup requires the full reference');
select throws_ok($q$select public.admin_group_buy_payout_preview_register_v4(0,'other','')$q$,'P0001',
 'group_buy_payout_register_invalid_filter','unsupported payout kind is rejected');
reset role;
update private.group_buy_payout_confirmation_previews_v2 set confirmed_at='2026-06-10 16:00:00+00'
 where snapshot_id=current_setting('test.second_formal_snapshot')::uuid;
update private.group_buy_payout_confirmation_previews_v2 set confirmed_at='2026-06-11 16:00:00+00'
 where snapshot_id=current_setting('test.zero_snapshot')::uuid;
set local role authenticated;
select is((select snapshot_id from public.admin_group_buy_payout_preview_register_v5(0,'all','','2026-06-11','2026-06-11')),
 current_setting('test.second_formal_snapshot')::uuid,'Taipei midnight starts the inclusive local day and ends the preceding day');
select is((select snapshot_id from public.admin_group_buy_payout_preview_register_v5(0,'zero','',null,'2026-06-12')),
 current_setting('test.zero_snapshot')::uuid,'open start date works with a receipt kind filter');
select is((select count(*) from public.admin_group_buy_payout_preview_register_v5(0,'positive','TEST-payout-01','2026-06-12',null)),
 0::bigint,'open end date excludes earlier exact reference matches');
select throws_ok($q$select public.admin_group_buy_payout_preview_register_v5(0,'all','','2026-06-12','2026-06-11')$q$,'P0001',
 'group_buy_payout_register_invalid_dates','reversed local date range is rejected');
select is(public.admin_group_buy_payout_preview_register_v6(1,'all','',null,null)->'totals',
 '{"count":2,"positive":1,"zero":1,"amount":359.50}'::jsonb,'totals cover all matches even when the first receipt is outside the page');
select is(public.admin_group_buy_payout_preview_register_v6(0,'zero','','2026-06-12','2026-06-12')->'totals',
 '{"count":1,"positive":0,"zero":1,"amount":0}'::jsonb,'totals use both local dates and the payout kind');
select is(public.admin_group_buy_payout_preview_register_v6(0,'positive','TEST-unknown',null,null),
 '{"rows":[],"totals":{"count":0,"positive":0,"zero":0,"amount":0}}'::jsonb,'empty filters return zero totals and no rows');
select is(jsonb_array_length(public.admin_group_buy_payout_preview_export_v2('all','',null,null)),2,
 'full export contains both confirmed receipts');
select is(public.admin_group_buy_payout_preview_export_v2('zero','','2026-06-12','2026-06-12')->0->>'snapshot_id',
 current_setting('test.zero_snapshot'),'full export inherits the kind and local dates');
select is(public.admin_group_buy_payout_preview_export_v2('positive','TEST-unknown',null,null),'[]'::jsonb,
 'full export has no rows when a reference does not match');
select throws_ok('select public.admin_group_buy_payout_preview_register_v2(-1)','P0001',
 'group_buy_settlement_invalid_page','payout register rejects invalid offsets');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok('select public.admin_group_buy_payout_preview_register_v2(0)','P0001',
 'group_buy_settlement_staff_required','ordinary admins cannot read the payout register');
select throws_ok('select public.admin_group_buy_payout_preview_register_v3(0)','P0001',
 'group_buy_settlement_staff_required','ordinary admins cannot read registered snapshot amounts');
select throws_ok($q$select public.admin_group_buy_payout_preview_register_v6(0,'all','',null,null)$q$,'P0001',
 'group_buy_settlement_staff_required','ordinary admins cannot read payout totals');
select throws_ok($q$select public.admin_group_buy_payout_preview_export_v2('all','',null,null)$q$,'P0001',
 'group_buy_settlement_staff_required','ordinary admins cannot export payout receipts');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
reset role;
insert into public.group_buy_proposals_v2(
 id,proposer_user_id,title,retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,
 scheduled_week,weekly_slot,status,proposer_category,required_reward_item_quantity,fee_base_snapshot,fee_per_order_snapshot
) values ('f2000000-0000-4000-8000-000000000091','f1000000-0000-4000-8000-000000000002','Negative linked deduction',100,50,50,
 'fixture','fixture','2099-06-01',2,'closed','individual_member',2,1000,0);
insert into public.group_buy_v2_orders(
 id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,status,
 paid_at,verified_by,payment_reference,shipped_at,delivered_at
) select 'f5100000-0000-4000-8000-000000000091','f2000000-0000-4000-8000-000000000091',
 buyer_id,gen_random_uuid(),quantity,unit_price,shipping_fee,expires_at,status,
 paid_at,verified_by,'fixture-negative-linked-bank',shipped_at,delivered_at
 from public.group_buy_v2_orders where id='f5100000-0000-4000-8000-000000000090';
insert into private.group_buy_settlement_approval_preview_campaigns_v2 values ('f2000000-0000-4000-8000-000000000091');
select private.group_buy_record_delivery_clearance_v2('f5100000-0000-4000-8000-000000000091',gen_random_uuid(),'Fixture clearance');
select private.group_buy_record_shipping_reconciliation_v2('f2000000-0000-4000-8000-000000000091',gen_random_uuid(),120,0,'Fixture shipping');
select set_config('test.negative_linked_snapshot',private.group_buy_capture_formal_settlement_snapshot_v2(
 'f2000000-0000-4000-8000-000000000091',gen_random_uuid())::text,true);
set local role authenticated;
select set_config('test.negative_linked_deduction',public.admin_record_group_buy_agreed_deduction_evidence_preview_v2(
 'f2000000-0000-4000-8000-000000000091',gen_random_uuid(),51,50,120,'Fixture deduction exceeds product amount')::text,true);
select public.admin_link_group_buy_deduction_snapshot_preview_v2('f2000000-0000-4000-8000-000000000091',
 current_setting('test.negative_linked_snapshot')::uuid,current_setting('test.negative_linked_deduction')::uuid);
select public.admin_approve_group_buy_settlement_preview_v2('f2000000-0000-4000-8000-000000000091',
 current_setting('test.negative_linked_snapshot')::uuid,'Fixture approval with negative payout held');
select is((select payout_enabled from public.admin_group_buy_settlement_approval_preview_v4(
 'f2000000-0000-4000-8000-000000000091',current_setting('test.negative_linked_snapshot')::uuid)),false,
 'negative calculated payout cannot be confirmed in the UI');
select set_config('test.negative_linked_review',public.admin_group_buy_formal_settlement_review_v2(
 'f2000000-0000-4000-8000-000000000091')::text,true);
select set_config('test.negative_linked_receipt',public.admin_record_group_buy_negative_balance_preview_v2(
 'f2000000-0000-4000-8000-000000000091',current_setting('test.negative_linked_review')::jsonb,'Fixture linked negative review')::text,true);
select is(public.admin_record_group_buy_negative_balance_preview_v2('f2000000-0000-4000-8000-000000000091',
 current_setting('test.negative_linked_review')::jsonb,'Fixture linked negative review')::text,
 current_setting('test.negative_linked_receipt'),'linked negative evidence retries without duplicating review');
select is((select product_net from public.admin_group_buy_negative_balance_preview_v2('f2000000-0000-4000-8000-000000000091',
 current_setting('test.negative_linked_review')::jsonb) where matches_current),-1::numeric,'manual review uses the balance after deductions');
select throws_ok($q$select public.admin_record_group_buy_negative_balance_preview_v2('f2000000-0000-4000-8000-000000000091',
 '{}'::jsonb,'Stale review')$q$,'P0001','group_buy_negative_balance_review_changed','stale negative basis is rejected');
select results_eq(
 $q$select product_net,deduction_snapshot_id,note from public.admin_group_buy_negative_balance_history_v2('f2000000-0000-4000-8000-000000000091',0)$q$,
 $e$select -1::numeric,current_setting('test.negative_linked_snapshot')::uuid,'Fixture linked negative review'::text$e$,
 'history includes the saved deduction snapshot and negative amount');
select is((select count(*) from public.admin_group_buy_negative_balance_history_v2('f2000000-0000-4000-8000-000000000090',0)),
 0::bigint,'negative history is scoped to the selected campaign');
select throws_ok($q$select public.admin_group_buy_negative_balance_history_v2('f2000000-0000-4000-8000-000000000091',-1)$q$,
 'P0001','group_buy_settlement_invalid_page','negative history rejects invalid offsets');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select public.admin_group_buy_negative_balance_history_v2('f2000000-0000-4000-8000-000000000091',0)$q$,
 'P0001','group_buy_settlement_staff_required','unprivileged actor cannot read negative review history');
select set_config('request.jwt.claims','{"sub":"f1000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select throws_ok($q$select public.admin_confirm_group_buy_payout_preview_v2('f2000000-0000-4000-8000-000000000091',
 current_setting('test.negative_linked_snapshot')::uuid,0,null)$q$,'P0001','group_buy_payout_preview_negative_balance',
 'negative calculated payout cannot be closed as zero');
select throws_ok($q$select public.admin_link_group_buy_deduction_snapshot_preview_v2('f2000000-0000-4000-8000-000000000090',
 current_setting('test.negative_linked_snapshot')::uuid,gen_random_uuid())$q$,'P0001','group_buy_settlement_approval_snapshot_stale',
 'links cannot cross campaign boundaries');
reset role;
select * from finish();
rollback;
