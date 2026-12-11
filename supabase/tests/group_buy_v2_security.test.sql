begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(53);
select ok(not has_table_privilege('authenticated','public.group_buy_v2_orders','INSERT'),'buyers cannot insert orders directly');
select ok(not has_table_privilege('authenticated','public.group_buy_v2_fulfillment','SELECT'),'recipient data is private');
select ok(not has_table_privilege('anon','public.group_buy_v2_payment_reports','SELECT'),'anonymous cannot read payment reports');
select ok(not has_table_privilege('service_role','public.group_buy_v2_orders','UPDATE'),'service role cannot bypass order transitions');
select ok(not has_function_privilege('authenticated','public.group_buy_v2_quoted_checkout(uuid,uuid,integer,timestamptz,text,text,text,text,text,text,text)','EXECUTE'),'draft checkout remains disabled');
select ok(not has_function_privilege('authenticated','public.group_buy_v2_confirm_payout(uuid,numeric,text)','EXECUTE'),'payout remains disabled');
select ok(not has_table_privilege('authenticated','public.group_buy_v2_staff_permissions','INSERT'),'users cannot grant themselves staff rights');
select ok(not has_function_privilege('anon','public.group_buy_v2_seller_fulfillment(uuid)','EXECUTE'),'anonymous cannot call seller fulfillment');
select ok(not has_function_privilege('anon','public.submit_group_buy_application_v2(uuid,uuid,jsonb)','EXECUTE'),
 'anonymous cannot submit group-buy proposals');
select ok(not has_table_privilege('authenticated','private.group_buy_application_preview_v2','INSERT'),
 'users cannot enable proposal preview for themselves');
set local role authenticated;
select is(public.group_buy_application_options_v2()->>'enabled','false','proposal preview defaults to closed');
reset role;
select ok(not has_function_privilege('anon','public.admin_group_buy_application_action_v2(uuid,text,text,uuid,date)','EXECUTE'),
 'anonymous cannot review proposals');
set local role authenticated;
select throws_ok('select public.admin_group_buy_application_queue_v2()','P0001','admin_required','non-admin cannot read proposal queue');
select is((select count(*) from public.my_group_buy_application_reviews_v2()),0::bigint,'unauthenticated identity sees no review outcome');
reset role;
select ok(not has_function_privilege('authenticated','public.group_buy_v2_shipping_quote(uuid,text,integer)','EXECUTE'),
 'quantity-aware shipping quote remains internal');
select ok(not has_function_privilege('authenticated','private.validate_group_buy_shipping_v2(jsonb,integer)','EXECUTE'),
 'shipping validation is server-side');
select throws_ok($q$select private.validate_group_buy_shipping_v2(
 '[{"method":"home","fee_per_box":"60","units_per_box":"51"}]'::jsonb,50)$q$,
 'P0001','invalid_group_buy_shipping','box capacity cannot exceed proposal quantity');
select ok(not has_function_privilege('anon','public.member_group_buy_preview_checkout_v2(uuid,uuid,integer,numeric,jsonb)','EXECUTE'),
 'anonymous cannot reserve a preview order');
select ok(not has_table_privilege('authenticated','private.group_buy_checkout_preview_users_v2','INSERT'),
 'buyers cannot enable their own checkout preview');
set local role authenticated;
select is((select count(*) from public.member_group_buy_checkout_previews_v2()),0::bigint,'member preview starts closed');
select throws_ok($q$select public.admin_set_group_buy_checkout_preview_v2(null,true)$q$,
 'P0001','admin_required','operator permission is required to enable campaign preview');
reset role;
select ok(not has_function_privilege('anon','public.member_cancel_group_buy_preview_order_v2(uuid)','EXECUTE'),
 'anonymous cannot cancel a preview order');
select ok(not has_function_privilege('anon','public.admin_group_buy_preview_inventory_v2()','EXECUTE'),
 'anonymous cannot see preview inventory');
set local role authenticated;
select throws_ok('select public.member_cancel_group_buy_preview_order_v2(null)','P0001',
 'group_buy_preview_order_unavailable','unknown order cannot be cancelled');
select throws_ok('select public.admin_expire_group_buy_preview_orders_v2(null)','P0001',
 'admin_required','operators only can expire preview orders');
reset role;
select ok(not has_function_privilege('anon','public.submit_group_buy_application_with_photos_v2(uuid,uuid,jsonb,text[])','EXECUTE'),
 'anonymous cannot submit a proposal with photos');
select ok(not has_function_privilege('authenticated','public.submit_group_buy_application_v2(uuid,uuid,jsonb)','EXECUTE'),
 'the attachment transaction controls authenticated submission');
select ok(not has_table_privilege('authenticated','private.group_buy_application_photos_v2','SELECT'),
 'attachment paths have no direct read grant');
select is((select public from storage.buckets where id='group-buy-application-photos'),false,'proposal photos use private storage');
select ok(not has_function_privilege('anon','public.member_report_group_buy_preview_payment_v2(uuid,uuid,numeric,timestamptz,text)','EXECUTE'),
 'anonymous cannot report a payment');
select ok(not has_table_privilege('authenticated','private.group_buy_preview_payment_reviews_v2','INSERT'),'users cannot directly verify payments');
set local role authenticated;
select is((select count(*) from public.my_group_buy_preview_payment_reports_v2()),0::bigint,'missing buyer has no payment reports');
select throws_ok('select public.admin_group_buy_preview_payment_queue_v2()','P0001','admin_required','payment queue requires an operator');
reset role;
select ok(not has_function_privilege('anon','public.my_group_buy_preview_dispatch_queue_v2()','EXECUTE'),
 'anonymous cannot read the dispatch preview');
select ok(not has_table_privilege('authenticated','private.group_buy_preview_shipments_v2','SELECT'),
 'shipment data requires an owner-filtered endpoint');
set local role authenticated;
select is((select count(*) from public.my_group_buy_preview_dispatch_queue_v2()),0::bigint,'missing identity sees no seller dispatch rows');
select throws_ok('select public.member_receive_group_buy_preview_v2(null)','P0001',
 'group_buy_preview_order_unavailable','missing identity cannot confirm delivery');
reset role;
select ok(not has_function_privilege('anon','public.member_open_group_buy_preview_dispute_v2(uuid,text,text)','EXECUTE'),
 'anonymous cannot open delivery disputes');
select ok(not has_table_privilege('authenticated','private.group_buy_preview_delivery_disputes_v2','SELECT'),
 'dispute details require a filtered endpoint');
set local role authenticated;
select is((select count(*) from public.my_group_buy_preview_disputes_v2()),0::bigint,'missing buyer has no dispute history');
select throws_ok('select public.admin_group_buy_preview_disputes_v2()','P0001','admin_required','dispute queue requires an operator');
reset role;
select ok(not has_function_privilege('anon','public.admin_record_group_buy_preview_refund_v2(uuid,numeric,numeric,text)','EXECUTE'),
 'anonymous cannot record test refunds');
select ok(not has_table_privilege('authenticated','private.group_buy_preview_refunds_v2','SELECT'),'refund records require a filtered endpoint');
set local role authenticated;
select is((select count(*) from public.my_group_buy_preview_refunds_v2()),0::bigint,'missing buyer has no refunds');
select throws_ok('select public.admin_group_buy_preview_settlement_v2(null)','P0001','admin_required','settlement estimate requires an operator');
reset role;
select ok(not has_function_privilege('anon','public.admin_stage_group_buy_reward_v2(uuid,integer,text,date)','EXECUTE'),
 'anonymous callers cannot stage reward inventory');
select ok(not has_table_privilege('authenticated','private.group_buy_reward_inventory_v2','SELECT'),
 'reward inventory drafts are private');
set local role authenticated;
select throws_ok('select public.admin_group_buy_reward_inventory_v2(null)','P0001','admin_required','reward inventory requires an administrator');
reset role;
select ok(not has_function_privilege('anon','public.group_buy_gift_submission_details_v2(uuid)','EXECUTE'),
 'anonymous cannot read private gift details');
set local role authenticated;
select throws_ok('select public.group_buy_gift_submission_details_v2(null)','P0001','group_buy_application_unavailable',
 'gift details require the proposal owner or an administrator');
reset role;
select ok(not has_function_privilege('anon','public.admin_set_group_buy_reward_preview_v2(uuid,boolean)','EXECUTE'),
 'anonymous callers cannot enable gift preview');
select ok(not has_table_privilege('authenticated','private.group_buy_reward_allocations_v2','INSERT'),
 'gift reservations cannot be written directly');
set local role authenticated;
select throws_ok('select public.admin_set_group_buy_reward_preview_v2(null,true)','P0001','admin_required',
 'gift catalogue preview requires an administrator');
reset role;
select * from finish();
rollback;
