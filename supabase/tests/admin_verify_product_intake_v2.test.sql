begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(196);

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
select is((select item->>'period_year' from jsonb_array_elements(public.admin_product_intake_workspace_v2()->'plans') item
 where item->>'id'='af300000-0000-4000-8000-000000000001'),'2026','intake workspace shows the commitment year');
select throws_ok($q$select pg_temp.product_intake('af300000-0000-4000-8000-000000000002')$q$,
 'P0001','product_plan_not_eligible','unapproved plan rejected');
select throws_ok($q$select pg_temp.product_intake('af300000-0000-4000-8000-000000000003')$q$,
 'P0001','product_plan_not_eligible','service plan rejected');
select throws_ok($q$select pg_temp.product_intake(p_expires=>'2001-01-01')$q$,
 'P0001','product_batch_expired','expired batch rejected');
select is(pg_temp.product_intake(),'af400000-0000-4000-8000-000000000001'::uuid,'eligible batch enters stock');
select is(pg_temp.product_intake(),'af400000-0000-4000-8000-000000000001'::uuid,'retry reuses receipt');
select is((select item->>'period_year' from jsonb_array_elements(public.admin_product_intake_receipt_page_v2(
 'af300000-0000-4000-8000-000000000001',0)->'receipts') item
 where item->>'id'='af400000-0000-4000-8000-000000000001'),'2026','receipt page preserves the source commitment year');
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
select ok(not has_function_privilege('authenticated','private.reserve_enterprise_product_with_points_v2(uuid,uuid,uuid,integer)','EXECUTE'),
 'member cannot call the internal points transaction');
create function pg_temp.reserve_product(p_request uuid,p_quantity integer)
returns uuid language sql as $$
 select private.reserve_enterprise_product_with_points_v2(
  'af100000-0000-4000-8000-000000000002',p_request,reward_id,p_quantity)
 from public.enterprise_reward_stock_catalog_v2 where receipt_id='af400000-0000-4000-8000-000000000001'
$$;
select throws_ok($q$select pg_temp.reserve_product('af700000-0000-4000-8000-000000000001',2)$q$,
 'P0001','active_member_required','inactive membership cannot spend');
insert into public.memberships(user_id,membership_type,status)
values ('af100000-0000-4000-8000-000000000002','annual','active');
insert into private.membership_register(user_id,membership_year,membership_type,full_name,member_since,confirmed_by)
values ('af100000-0000-4000-8000-000000000002',2026,'annual','Synthetic product member','2026-01-01','af100000-0000-4000-8000-000000000001');

select throws_ok($q$select pg_temp.reserve_product('af700000-0000-4000-8000-000000000001',2)$q$,
 'P0001','insufficient_points','insufficient funds cannot reserve');
insert into public.point_transactions(user_id,tx_type,points,source_type)
values ('af100000-0000-4000-8000-000000000002','earn',800,'test');
select throws_ok($q$select pg_temp.reserve_product('af700000-0000-4000-8000-000000000001',9)$q$,
 'P0001','Insufficient verified stock','inventory shortfall leaves no debit');
select set_config('test.product_reservation',pg_temp.reserve_product('af700000-0000-4000-8000-000000000001',2)::text,true);
select is(pg_temp.reserve_product('af700000-0000-4000-8000-000000000001',2),
 current_setting('test.product_reservation')::uuid,'retry returns same reservation');
select is((select sum(points) from public.point_transactions where source_id=current_setting('test.product_reservation')::uuid),
 -150::bigint,'reservation records exactly one debit');
select is((select available_quantity from public.enterprise_reward_stock_v2 where receipt_id='af400000-0000-4000-8000-000000000001'),
 6,'reservation reduces the linked batch');
select private.cancel_enterprise_product_with_points_v2('af100000-0000-4000-8000-000000000002',current_setting('test.product_reservation')::uuid);
select private.cancel_enterprise_product_with_points_v2('af100000-0000-4000-8000-000000000002',current_setting('test.product_reservation')::uuid);
select is((select count(*) from public.point_transactions where source_id=current_setting('test.product_reservation')::uuid
 and source_type in ('enterprise_product_spend_v2','enterprise_product_refund_v2')
 and expires_at=(private.member_points_wallet('af100000-0000-4000-8000-000000000002')->>'expires_at')::timestamptz),2::bigint,
 'cancellation credits exactly once and retains annual expiry');
select is((select available_quantity from public.enterprise_reward_stock_v2 where receipt_id='af400000-0000-4000-8000-000000000001'),
 8,'cancelled reservation restores the original batch');
select ok(not has_function_privilege('authenticated','private.dispatch_enterprise_product_v2(uuid,text)','EXECUTE'),
 'dispatch remains internal');
select throws_ok($q$select private.dispatch_enterprise_product_v2(current_setting('test.product_reservation')::uuid,'TRACK-1')$q$,
 'P0001','product_redemption_unavailable','cancelled reservation cannot ship');
select set_config('test.product_dispatch',pg_temp.reserve_product('af700000-0000-4000-8000-000000000002',1)::text,true);
select lives_ok($q$select private.dispatch_enterprise_product_v2(current_setting('test.product_dispatch')::uuid,'TRACK-2')$q$,
 'active reservation can ship');
select lives_ok($q$select private.dispatch_enterprise_product_v2(current_setting('test.product_dispatch')::uuid,'TRACK-2')$q$,
 'dispatch retry is idempotent');
select throws_ok($q$select private.dispatch_enterprise_product_v2(current_setting('test.product_dispatch')::uuid,'OTHER')$q$,
 'P0001','product_dispatch_request_mismatch','dispatch retry cannot overwrite tracking');
select throws_ok($q$select private.cancel_enterprise_product_with_points_v2(
 'af100000-0000-4000-8000-000000000002',current_setting('test.product_dispatch')::uuid
)$q$,'P0001','product_already_dispatched','shipped reservation cannot refund or return stock through cancellation');
select ok(not has_function_privilege('anon','public.admin_update_product_redemption_v2(uuid,text,text)','EXECUTE'),'anon cannot update product redemptions');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select public.admin_product_redemptions_v2()','P0001','admin_required','member cannot list product redemptions');
select throws_ok($q$select public.admin_update_product_redemption_v2(current_setting('test.product_dispatch')::uuid,'cancel')$q$,
 'P0001','admin_required','member cannot cancel product redemptions');
select throws_ok($q$select public.admin_update_product_redemption_v2(current_setting('test.product_dispatch')::uuid,'dispatch','TRACK-2')$q$,
 'P0001','admin_required','member cannot dispatch product redemptions');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('test.product_admin_cancel',pg_temp.reserve_product('af700000-0000-4000-8000-000000000003',1)::text,true);
set local role authenticated;
select lives_ok($q$select public.admin_update_product_redemption_v2(current_setting('test.product_dispatch')::uuid,'dispatch','TRACK-2')$q$,
 'admin can repeat dispatch');
select lives_ok($q$select public.admin_update_product_redemption_v2(current_setting('test.product_admin_cancel')::uuid,'cancel')$q$,
 'admin can cancel');
select lives_ok($q$select public.admin_update_product_redemption_v2(current_setting('test.product_admin_cancel')::uuid,'cancel')$q$,
 'admin can repeat cancellation');
select is((select status from public.admin_product_redemptions_v2() where reservation_id=current_setting('test.product_admin_cancel')::uuid),
 'cancelled','admin sees cancelled state');
reset role;
select is((select count(*) from public.audit_logs where action='physical_stock_cancelled_v2'
 and subject_id=current_setting('test.product_admin_cancel') and actor_user_id='af100000-0000-4000-8000-000000000001'),
 1::bigint,'admin cancellation is audited once');
select ok(not has_function_privilege('anon','public.admin_preview_enterprise_product_catalog_v2()','EXECUTE'),'anon cannot preview stock');
set local role authenticated;
select is((select available_quantity from public.admin_preview_enterprise_product_catalog_v2() where title='Physical intake fixture'),
 7::bigint,'preview shows only remaining verified inventory');
select is((select count(*) from public.admin_preview_enterprise_product_catalog_v2() where title='Expiry filter fixture'),
 0::bigint,'legacy catalog items do not appear in preview');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select public.admin_preview_enterprise_product_catalog_v2()','P0001','admin_required','member cannot preview stock');
reset role;
select ok(not has_function_privilege('authenticated','private.enterprise_product_catalog_items_v2()','EXECUTE'),'internal catalog not directly readable');
create function pg_temp.product_order(p_request uuid,p_quantity integer,p_price integer,p_missing boolean default false)
returns uuid language sql as $$
 select private.reserve_enterprise_product_order_v2(
  'af100000-0000-4000-8000-000000000002',p_request,
  jsonb_build_array(jsonb_build_object('reward_id',reward_id,'quantity',p_quantity,'point_cost',p_price))
  || case when p_missing then '[{"reward_id":"ffffffff-ffff-ffff-ffff-ffffffffffff","quantity":1,"point_cost":75}]'::jsonb else '[]'::jsonb end)
 from public.enterprise_reward_stock_catalog_v2 where receipt_id='af400000-0000-4000-8000-000000000001'
$$;
select ok(not has_function_privilege('authenticated','private.reserve_enterprise_product_order_v2(uuid,uuid,jsonb)','EXECUTE'),
 'multi-product checkout remains private');
select throws_ok($q$select pg_temp.product_order('af800000-0000-4000-8000-000000000001',1,75,true)$q$,
 'P0001','product_order_stock_unavailable','unavailable second item rolls back checkout');
select is((select available_quantity from public.enterprise_reward_stock_v2 where receipt_id='af400000-0000-4000-8000-000000000001'),
 7,'failed multi-item order preserves first item stock');
select throws_ok($q$select pg_temp.product_order('af800000-0000-4000-8000-000000000001',1,76)$q$,
 'P0001','product_order_price_changed','checkout checks quoted points');
select set_config('test.product_order',pg_temp.product_order('af800000-0000-4000-8000-000000000001',1,75)::text,true);
select is(pg_temp.product_order('af800000-0000-4000-8000-000000000001',1,75),
 current_setting('test.product_order')::uuid,'checkout retry returns original order');
select throws_ok($q$select pg_temp.product_order('af800000-0000-4000-8000-000000000001',2,75)$q$,
 'P0001','product_order_request_mismatch','checkout retry cannot change order quantities');
set local role authenticated;
select throws_ok($q$select public.admin_update_enterprise_product_order_v2(current_setting('test.product_order')::uuid,'cancel')$q$,
 'P0001','admin_required','member cannot cancel grouped order');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('test.product_order_ship',pg_temp.product_order('af800000-0000-4000-8000-000000000002',1,75)::text,true);
set local role authenticated;
select lives_ok($q$select public.admin_update_enterprise_product_order_v2(current_setting('test.product_order')::uuid,'cancel')$q$,
 'admin can cancel grouped order');
select lives_ok($q$select public.admin_update_enterprise_product_order_v2(current_setting('test.product_order')::uuid,'cancel')$q$,
 'grouped cancellation can be retried');
select lives_ok($q$select public.admin_update_enterprise_product_order_v2(current_setting('test.product_order_ship')::uuid,'dispatch','GROUP-1')$q$,
 'admin can ship grouped order');
select is((select tracking_reference from public.admin_enterprise_product_orders_v2() where reservation_id=current_setting('test.product_order_ship')::uuid),
 'GROUP-1','admin sees grouped tracking');
select throws_ok($q$select public.admin_update_enterprise_product_order_v2(current_setting('test.product_order_ship')::uuid,'cancel')$q$,
 'P0001','product_order_already_dispatched','dispatched order cannot refund');
reset role;
select is((select count(*) from public.audit_logs where action='product_order_cancelled_v2'
 and subject_id=current_setting('test.product_order')),1::bigint,'grouped cancellation is audited once');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
create function pg_temp.delivery_checkout(p_fee integer,p_address text default '台北市測試路 1 號')
returns uuid language sql as $$
 select private.checkout_enterprise_product_delivery_v2(
  'af800000-0000-4000-8000-000000000003',
  jsonb_build_array(jsonb_build_object('reward_id',reward_id,'quantity',1,'point_cost',75)),
  '測試收件人','0912345678',p_address,p_fee)
 from public.enterprise_reward_stock_catalog_v2 where receipt_id='af400000-0000-4000-8000-000000000001'
$$;
select throws_ok('select pg_temp.delivery_checkout(60)','P0001','product_delivery_unavailable','unconfigured delivery cannot checkout');
insert into private.enterprise_product_delivery_policy_v2(fee_ntd) values (60);
select throws_ok('select pg_temp.delivery_checkout(50)','P0001','product_delivery_fee_changed','delivery fee must match trusted quote');
select set_config('test.product_delivery',pg_temp.delivery_checkout(60)::text,true);
update private.enterprise_product_delivery_policy_v2 set fee_ntd=70;
select is(pg_temp.delivery_checkout(60),current_setting('test.product_delivery')::uuid,'delivery retry preserves original quote');
select throws_ok($q$select pg_temp.delivery_checkout(60,'其他地址')$q$,'P0001','product_order_request_mismatch','retry cannot change recipient details');
select is((select fee_ntd from private.enterprise_product_delivery_v2 where order_id=current_setting('test.product_delivery')::uuid),
 60,'delivery snapshot preserves fee');
select ok(not has_table_privilege('authenticated','private.enterprise_product_delivery_v2','SELECT'),'member cannot read delivery table directly');
select ok(not has_function_privilege('anon','public.admin_enterprise_product_delivery_v2(uuid)','EXECUTE'),
 'anon cannot read order delivery');
set local role authenticated;
select throws_ok($q$select public.admin_enterprise_product_delivery_v2(current_setting('test.product_delivery')::uuid)$q$,
 'P0001','admin_required','member cannot use admin delivery lookup');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is((select address from public.admin_enterprise_product_delivery_v2(current_setting('test.product_delivery')::uuid)),
 '台北市測試路 1 號','admin can look up designated order recipient');
select is((select count(*) from public.admin_enterprise_product_delivery_v2(current_setting('test.product_order_ship')::uuid)),
 0::bigint,'order without delivery data returns no row');
select public.admin_update_enterprise_product_order_v2(current_setting('test.product_delivery')::uuid,'cancel');
select is((select count(*) from public.admin_enterprise_product_delivery_v2(current_setting('test.product_delivery')::uuid)),
 0::bigint,'cancelled order no longer returns recipient');
reset role;
select ok(not has_function_privilege('anon','public.member_enterprise_product_catalog_v2()','EXECUTE'),'anonymous cannot access member catalog');
set local role authenticated;
select throws_ok('select public.member_enterprise_product_catalog_v2()','P0001','active_member_required','admin role alone does not grant member catalog access');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select is((public.member_enterprise_product_catalog_v2()->>'delivery_fee_ntd')::int,70,'active member can see current fee');
select is(jsonb_array_length(public.member_enterprise_product_catalog_v2()->'items'),1,'active member sees verified catalog item');
reset role;
create function pg_temp.preview_checkout()
returns uuid language sql as $$
 select public.member_checkout_enterprise_products_v2(
 'af800000-0000-4000-8000-000000000004',
 jsonb_build_array(jsonb_build_object('reward_id',current_setting('test.preview_reward')::uuid,'quantity',1,'point_cost',75)),
 '測試收件人','0912345678','台北市測試路 1 號',0)
$$;
select set_config('test.preview_reward',reward_id::text,true)
 from public.enterprise_reward_stock_catalog_v2 where receipt_id='af400000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok('select pg_temp.preview_checkout()','P0001','product_checkout_closed','preview is closed by default');
reset role;
update private.enterprise_product_delivery_policy_v2 set fee_ntd=0,checkout_preview_enabled=true;
set local role authenticated;
select throws_ok('select pg_temp.preview_checkout()','P0001','product_checkout_closed','preview rejects member outside allowlist');
reset role;
insert into private.enterprise_product_checkout_preview_v2 values ('af100000-0000-4000-8000-000000000002');
set local role authenticated;
select is(public.member_enterprise_product_catalog_v2()->>'checkout_enabled','true','eligible member sees checkout preview');
select set_config('test.preview_order',pg_temp.preview_checkout()::text,true);
select is(pg_temp.preview_checkout(),current_setting('test.preview_order')::uuid,'allowed member can retry without creating another order');
reset role;
select ok(not has_function_privilege('anon','public.member_enterprise_product_orders_v2()','EXECUTE'),'anon cannot read redemption history');
set local role authenticated;
select is((select status from public.member_enterprise_product_orders_v2() where order_id=current_setting('test.preview_order')::uuid),
 'reserved','member can recover own submitted preview order');
select is((select status from public.member_enterprise_product_orders_v2() where order_id=current_setting('test.product_delivery')::uuid),
 'cancelled','member can see own cancellation');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*) from public.member_enterprise_product_orders_v2()),0::bigint,'other account cannot read member orders');
reset role;
select ok(not has_function_privilege('anon','public.admin_enterprise_product_packing_list_v2(uuid)','EXECUTE'),'anon cannot read packing details');
set local role authenticated;
select results_eq(
 $q$select source,batch,quantity,expires_on from public.admin_enterprise_product_packing_list_v2(current_setting('test.preview_order')::uuid)$q$,
 $$values ('enterprise'::text,'BATCH-001'::text,1,'2099-12-31'::date)$$,
 'packing uses the actual reserved batch');
select is((select count(*) from public.admin_enterprise_product_packing_list_v2(current_setting('test.product_order_ship')::uuid)),
 0::bigint,'shipped orders have no pending packing list');
select is((select count(*) from public.admin_enterprise_product_packing_list_v2(current_setting('test.product_delivery')::uuid)),
 0::bigint,'cancelled orders have no pending packing list');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select public.admin_enterprise_product_packing_list_v2(current_setting('test.preview_order')::uuid)$q$,
 'P0001','admin_required','order owner cannot read internal packing details');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('test.intake_expected',jsonb_build_array(e.legal_name,r.reference_note,s.available_quantity)::text,true)
from public.enterprise_share_receipts r join public.enterprise_share_plans p on p.id=r.plan_id
join public.enterprises e on e.id=p.enterprise_id join public.enterprise_reward_stock_v2 s on s.receipt_id=r.id
where r.id='af400000-0000-4000-8000-000000000001';
set local role authenticated;
select is((select jsonb_build_array(item->>'enterprise_name',item->>'reference_note',(item->>'available_quantity')::integer)
 from jsonb_array_elements(public.admin_product_intake_workspace_v2()->'receipts') item
 where item->>'id'='af400000-0000-4000-8000-000000000001'),
 current_setting('test.intake_expected')::jsonb,'workspace shows enterprise, original inspection note and unallocated units');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select public.admin_product_intake_workspace_v2()','P0001','admin_required','member cannot read inspection note');
reset role;
select ok(not has_function_privilege('anon','public.admin_product_intake_receipt_page_v2(uuid,integer)','EXECUTE'),'anon cannot query receipt history');
set local role authenticated;
select throws_ok('select public.admin_product_intake_receipt_page_v2(null,0)','P0001','admin_required','member cannot query paged history');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is(jsonb_array_length(public.admin_product_intake_receipt_page_v2('af300000-0000-4000-8000-000000000002',0)->'receipts'),
 0,'other plan does not return receipts from the fixture plan');
select ok(jsonb_array_length(public.admin_product_intake_receipt_page_v2('af300000-0000-4000-8000-000000000001',0)->'receipts')>0,
 'selected plan returns its receipts');
select is(jsonb_array_length(public.admin_product_intake_receipt_page_v2(null,1000)->'receipts'),0,'offset after final page returns an empty result');
select throws_ok('select public.admin_product_intake_receipt_page_v2(null,-1)','P0001','invalid_product_intake_page','negative offset rejected');
reset role;
create function pg_temp.delivery_event(p_n integer,p_state text,p_expected text default null,p_note text default '物流紀錄')
returns void language sql as $$
 select public.admin_record_product_delivery_event_v2(current_setting('test.preview_order')::uuid,
   ('af900000-0000-4000-8000-'||lpad(p_n::text,12,'0'))::uuid,p_state,p_note,p_expected)
$$;
select ok(not has_function_privilege('anon','public.admin_product_delivery_events_v2(uuid)','EXECUTE'),'anon cannot read delivery events');
select ok(not has_table_privilege('authenticated','private.enterprise_product_delivery_events_v2','SELECT'),'events remain private');
set local role authenticated;
select throws_ok($q$select pg_temp.delivery_event(1,'delivery_exception')$q$,'P0001','product_order_not_dispatched','reserved order cannot register delivery exception');
select public.admin_update_enterprise_product_order_v2(current_setting('test.preview_order')::uuid,'dispatch','PREVIEW-RETURN');
select throws_ok($q$select pg_temp.delivery_event(2,'return_received')$q$,'P0001','invalid_product_delivery_transition','return requires an open delivery exception');
select lives_ok($q$select pg_temp.delivery_event(1,'delivery_exception')$q$,'admin records delivery exception');
select lives_ok($q$select pg_temp.delivery_event(1,'delivery_exception')$q$,'retry retains the original event');
select throws_ok($q$select pg_temp.delivery_event(1,'delivery_exception',null,'改寫')$q$,'P0001','product_delivery_event_mismatch','retry cannot rewrite audit note');
select is((select count(*) from public.admin_product_delivery_events_v2(current_setting('test.preview_order')::uuid)),
 1::bigint,'exception recorded once');
select is((select status from public.admin_enterprise_product_orders_v2() where reservation_id=current_setting('test.preview_order')::uuid),
 'delivery_exception','admin sees outstanding exception');
select throws_ok($q$select pg_temp.delivery_event(2,'return_received')$q$,'P0001','product_delivery_event_changed','stale operator must refresh');
select lives_ok($q$select pg_temp.delivery_event(2,'delivery_resumed',(
 select id from public.admin_product_delivery_events_v2(current_setting('test.preview_order')::uuid) limit 1
))$q$,'operator can resume delivery');
select lives_ok($q$select pg_temp.delivery_event(3,'delivery_exception',(
 select id from public.admin_product_delivery_events_v2(current_setting('test.preview_order')::uuid) limit 1
))$q$,'resumed order can encounter a further exception');
select lives_ok($q$select pg_temp.delivery_event(4,'return_received',(
 select id from public.admin_product_delivery_events_v2(current_setting('test.preview_order')::uuid) limit 1
))$q$,'operator records returned parcel');
select throws_ok($q$select pg_temp.delivery_event(5,'delivery_resumed',(
 select id from public.admin_product_delivery_events_v2(current_setting('test.preview_order')::uuid) limit 1
))$q$,'P0001','invalid_product_delivery_transition','received return cannot go back into transit');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is((select status from public.member_enterprise_product_orders_v2() where order_id=current_setting('test.preview_order')::uuid),
 'return_received','member sees returned parcel pending inspection');
select throws_ok($q$select public.admin_product_delivery_events_v2(current_setting('test.preview_order')::uuid)$q$,
 'P0001','admin_required','member cannot read internal event details');
select throws_ok($q$select pg_temp.delivery_event(5,'delivery_resumed')$q$,
 'P0001','admin_required','member cannot record delivery events');
reset role;
create function pg_temp.complete_product_return(p_n integer,p_restock boolean,p_expected text)
returns void language sql as $$
 select public.admin_complete_product_return_v2(current_setting('test.preview_order')::uuid,
   ('afa00000-0000-4000-8000-'||lpad(p_n::text,12,'0'))::uuid,p_restock,'批次及數量驗收',p_expected)
$$;
select ok(not has_function_privilege('anon','public.admin_complete_product_return_v2(uuid,uuid,boolean,text,text)','EXECUTE'),
 'anon cannot complete product returns');
select set_config('test.return_stock_before',available_quantity::text,true)
 from public.enterprise_reward_stock_v2 where receipt_id='af400000-0000-4000-8000-000000000001';
select set_config('test.return_event',(select id::text from private.enterprise_product_delivery_events_v2
 where order_id=current_setting('test.preview_order')::uuid order by id desc limit 1),true);
set local role authenticated;
select throws_ok($q$select pg_temp.complete_product_return(1,true,current_setting('test.return_event'))$q$,
 'P0001','admin_required','member cannot complete their return');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select throws_ok($q$select pg_temp.complete_product_return(1,true,'0')$q$,
 'P0001','product_delivery_event_changed','stale inspection cannot complete a return');
select lives_ok($q$select pg_temp.complete_product_return(1,true,current_setting('test.return_event'))$q$,
 'approved inspection returns original allocation and points');
select lives_ok($q$select pg_temp.complete_product_return(1,true,current_setting('test.return_event'))$q$,
 'inspection retry does not issue a second refund');
select throws_ok($q$select pg_temp.complete_product_return(1,false,current_setting('test.return_event'))$q$,
 'P0001','product_delivery_event_mismatch','inspection retry cannot change its disposition');
select is((select count(*) from public.admin_product_delivery_events_v2(current_setting('test.preview_order')::uuid) where state='return_restocked'),
 1::bigint,'stock disposition is recorded once');
reset role;
select is((select available_quantity from public.enterprise_reward_stock_v2 where receipt_id='af400000-0000-4000-8000-000000000001'),
 current_setting('test.return_stock_before')::integer+1,'one inspected unit re-enters original stock');
select results_eq(
 $q$select t.points,t.expires_at from public.point_transactions t
 join private.enterprise_product_order_lines_v2 l on l.reservation_id=t.source_id
 where l.order_id=current_setting('test.preview_order')::uuid and t.source_type='enterprise_product_refund_v2'$q$,
 $q$select p.points,p.points_expires_at from private.enterprise_product_points_v2 p
 join private.enterprise_product_order_lines_v2 l on l.reservation_id=p.reservation_id
 where l.order_id=current_setting('test.preview_order')::uuid$q$,
 'ledger contains one matching refund at original expiration');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select is((select status from public.member_enterprise_product_orders_v2() where order_id=current_setting('test.preview_order')::uuid),
 'return_restocked','member sees closed return');
reset role;
select ok(not has_function_privilege('anon','public.admin_product_return_batches_v2(uuid)','EXECUTE'),
 'anon cannot read inspected batches');
select ok(not has_function_privilege('authenticated','private.complete_product_return_v2(uuid,uuid,boolean,text,text,uuid[],uuid[])','EXECUTE'),
 'authenticated role cannot invoke the internal return function');
set local role authenticated;
select throws_ok($q$select public.admin_product_return_batches_v2(current_setting('test.preview_order')::uuid)$q$,
 'P0001','admin_required','owner cannot read return batch audit');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select is((select count(*) from public.admin_product_return_batches_v2(current_setting('test.preview_order')::uuid)
 where restocked and batch='BATCH-001'),1::bigint,'whole-order return history shows the original restocked batch');
reset role;
select ok(not has_function_privilege('anon','public.member_enterprise_product_order_history_v2()','EXECUTE'),
 'anonymous users cannot read point refund history');
set local role authenticated;
select is((select count(*) from public.member_enterprise_product_order_history_v2()),0::bigint,
 'another account cannot see refunded orders');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is((select (point_refunds->0->>'points')::integer from public.member_enterprise_product_order_history_v2()
 where order_id=current_setting('test.preview_order')::uuid),75,'returned order shows the posted points amount');
select is((select jsonb_array_length(point_refunds) from public.member_enterprise_product_order_history_v2()
 where order_id=current_setting('test.product_delivery')::uuid),1,'cancelled order shows its posted refund');
select is((select point_refunds->0->'items' from public.member_enterprise_product_order_history_v2()
 where order_id=current_setting('test.preview_order')::uuid),
 '[{"title":"Physical intake fixture","quantity":1,"points":75}]'::jsonb,
 'member sees only the returned product name, quantity and ledger points');
reset role;
select ok(not has_function_privilege('anon','public.admin_complete_partial_product_return_v2(uuid,uuid,uuid[],uuid[],text,text)','EXECUTE'),
 'anonymous users cannot close a partial return');
select set_config('test.partial_line',reservation_id::text,true)
 from private.enterprise_product_order_lines_v2 where order_id=current_setting('test.product_order_ship')::uuid;
create function pg_temp.partial_product_return(p_returned uuid[],p_restocked uuid[])
returns void language sql as $$
 select public.admin_complete_partial_product_return_v2(current_setting('test.product_order_ship')::uuid,
   'afb00000-0000-4000-8000-000000000001',p_returned,p_restocked,'部分退回',
   current_setting('test.partial_event',true))
$$;
set local role authenticated;
select throws_ok($q$select pg_temp.partial_product_return('{}','{}')$q$,
 'P0001','admin_required','member cannot close a partial return');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.admin_record_product_delivery_event_v2(current_setting('test.product_order_ship')::uuid,
 'afb00000-0000-4000-8000-000000000002','delivery_exception','配送異常',null);
select set_config('test.partial_event',id,true) from public.admin_product_delivery_events_v2(
 current_setting('test.product_order_ship')::uuid) where state='delivery_exception';
select throws_ok($q$select pg_temp.partial_product_return(
 array[current_setting('test.partial_line')::uuid],'{}')$q$,
 'P0001','invalid_product_return_selection','single-line order requires the whole return flow');
select throws_ok($q$select pg_temp.partial_product_return(
 array[current_setting('test.partial_line')::uuid],array['afb00000-0000-4000-8000-000000000003'::uuid])$q$,
 'P0001','invalid_product_return_selection','cannot restock a line that was not returned');
select is((select count(*) from public.admin_product_delivery_events_v2(
 current_setting('test.product_order_ship')::uuid) where state='delivery_exception'),
 1::bigint,'invalid partial return preserves the open exception');
select lives_ok($q$select public.admin_record_product_delivery_event_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000004','delivered',
 '已核對簽收',current_setting('test.partial_event'))$q$,'admin confirms delivery from an exception');
select lives_ok($q$select public.admin_record_product_delivery_event_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000004','delivered',
 '已核對簽收',current_setting('test.partial_event'))$q$,'delivery confirmation retry is idempotent');
select is((select status from public.admin_enterprise_product_orders_v2()
 where reservation_id=current_setting('test.product_order_ship')::uuid),'delivered','confirmed delivery has its own order state');
select throws_ok($q$select public.admin_record_product_delivery_event_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000005','delivery_exception',
 '晚到的更新',current_setting('test.partial_event'))$q$,
 'P0001','product_delivery_event_changed','stale event cannot replace delivery confirmation');
select lives_ok($q$select public.admin_record_product_delivery_event_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000005','delivery_exception',
 '送達後收到退件', (select id from public.admin_product_delivery_events_v2(
 current_setting('test.product_order_ship')::uuid) limit 1))$q$,'delivered order can reopen for a later return');
select ok(not has_function_privilege('anon','public.member_report_product_delivery_issue_v2(uuid,uuid,text)','EXECUTE'),
 'anonymous users cannot report a delivery issue');
select throws_ok($q$select public.member_report_product_delivery_issue_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000007','跨帳號回報')$q$,
 'P0001','product_order_unavailable','another account cannot report a member order');
select public.admin_record_product_delivery_event_v2(current_setting('test.product_order_ship')::uuid,
 'afb00000-0000-4000-8000-000000000006','delivered','已核對簽收',
 (select id from public.admin_product_delivery_events_v2(current_setting('test.product_order_ship')::uuid) limit 1));
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select lives_ok($q$select public.member_report_product_delivery_issue_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000007','包裝損傷')$q$,
 'owner can report a delivery issue after the order was delivered');
select lives_ok($q$select public.member_report_product_delivery_issue_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000007','包裝損傷')$q$,
 'member delivery report can be retried');
reset role;
select is((select count(*) from private.enterprise_product_delivery_events_v2
 where order_id=current_setting('test.product_order_ship')::uuid
   and actor_id='af100000-0000-4000-8000-000000000002' and state='delivery_exception' and note='包裝損傷'),
 1::bigint,'one member report is preserved for the admin');
reset role;
select ok(not has_function_privilege('anon','public.member_product_delivery_timeline_v2(uuid)','EXECUTE'),
 'anonymous cannot read member delivery timelines');
set local role authenticated;
select is((select event_type from public.member_product_delivery_timeline_v2(
 current_setting('test.product_order_ship')::uuid) limit 1),
 'member_issue_reported','member sees the receipt of their delivery report as the latest event');
select ok(exists(select 1 from public.member_product_delivery_timeline_v2(
 current_setting('test.product_order_ship')::uuid) where event_type='dispatched' and occurred_at is not null),
 'timeline includes original dispatch');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select is((select count(*) from public.member_product_delivery_timeline_v2(
 current_setting('test.product_order_ship')::uuid)),0::bigint,'another account cannot read timeline');
reset role;
select set_config('test.issue_event',id,true) from public.admin_product_delivery_history_v2(
 current_setting('test.product_order_ship')::uuid) limit 1;
select throws_ok($q$select public.admin_acknowledge_product_delivery_issue_v2(
 current_setting('test.product_order_ship')::uuid,'0')$q$,
 'P0001','product_delivery_event_changed','stale acknowledgement is rejected');
select set_config('test.issue_ack',public.admin_acknowledge_product_delivery_issue_v2(
 current_setting('test.product_order_ship')::uuid,current_setting('test.issue_event'))::text,true);
select is(public.admin_acknowledge_product_delivery_issue_v2(
 current_setting('test.product_order_ship')::uuid,current_setting('test.issue_event')),
 current_setting('test.issue_ack')::timestamptz,'acknowledgement preserves the original time on retry');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.admin_acknowledge_product_delivery_issue_v2(
 current_setting('test.product_order_ship')::uuid,current_setting('test.issue_event'))$q$,
 'P0001','admin_required','member cannot acknowledge their own report');
select is((select event_type from public.member_product_delivery_timeline_v2(
 current_setting('test.product_order_ship')::uuid) limit 1),'issue_acknowledged','member sees the acknowledgement');
reset role;
set local role authenticated;
select throws_ok($q$select public.admin_enterprise_product_delivery_queue_v2('all',null)$q$,
 'P0001','admin_required','member cannot read the admin delivery queue');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select is((select reservation_id from public.admin_enterprise_product_delivery_queue_v2('exceptions','GROUP-1')),
 current_setting('test.product_order_ship')::uuid,'exact tracking lookup finds the open exception');
select is((select count(*) from public.admin_enterprise_product_delivery_queue_v2('unacknowledged','GROUP-1')),
 0::bigint,'acknowledged exception is excluded from the unacknowledged queue');
select is((select count(*) from public.admin_enterprise_product_delivery_queue_v2('all','GROUP')),
 0::bigint,'tracking lookup does not match a partial code');
select throws_ok($q$select public.admin_enterprise_product_delivery_queue_v2('invalid',null)$q$,
 'P0001','invalid_product_delivery_queue_filter','unexpected queue filter is rejected');
select is((select reservation_id from public.admin_enterprise_product_delivery_page_v2('all','GROUP-1',0,1)),
 current_setting('test.product_order_ship')::uuid,'first page contains exact tracking match');
select is((select count(*) from public.admin_enterprise_product_delivery_page_v2('all','GROUP-1',1,1)),
 0::bigint,'second page excludes the first page match');
select throws_ok($q$select public.admin_enterprise_product_delivery_page_v2('all',null,-1,25)$q$,
 'P0001','invalid_product_delivery_queue_page','invalid page offset is rejected');
select is((select delivery_exceptions from public.admin_enterprise_product_delivery_workload_v2()),
 (select count(*) from public.admin_enterprise_product_delivery_queue_v2('exceptions',null)),
 'delivery issue total counts open cases');
select is((select unacknowledged from public.admin_enterprise_product_delivery_workload_v2()),
 (select count(*) from public.admin_enterprise_product_delivery_queue_v2('unacknowledged',null)),
 'acknowledged case leaves the unacknowledged workload');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select public.admin_enterprise_product_delivery_workload_v2()$q$,
 'P0001','admin_required','member cannot read operational totals');
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('test.pending_dispatch_order',pg_temp.product_order(
 'af800000-0000-4000-8000-000000000099',1,75)::text,true);
set local role authenticated;
select is((select status from public.admin_enterprise_product_delivery_page_v2(
 'pending_dispatch',current_setting('test.pending_dispatch_order'),0,25)),'reserved','pending dispatch filter includes reserved orders');
select is((select count(*) from public.admin_enterprise_product_delivery_page_v2(
 'pending_dispatch','GROUP-1',0,25)),0::bigint,'pending dispatch filter excludes dispatched orders');
select lives_ok($q$select public.admin_correct_product_tracking_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000011',
 'GROUP-1','GROUP-2','核對物流單')$q$,'administrator corrects the tracking number');
select lives_ok($q$select public.admin_correct_product_tracking_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000011',
 'GROUP-1','GROUP-2','核對物流單')$q$,'a retry does not create another correction');
select throws_ok($q$select public.admin_correct_product_tracking_v2(
 current_setting('test.product_order_ship')::uuid,'afb00000-0000-4000-8000-000000000012',
 'GROUP-1','GROUP-3','過時單號')$q$,'P0001','product_tracking_changed','stale correction is rejected');
select is((select count(*) from public.admin_product_tracking_corrections_v2(
 current_setting('test.product_order_ship')::uuid) where previous_tracking='GROUP-1' and new_tracking='GROUP-2'),
 1::bigint,'original tracking remains in one audit record');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select public.admin_product_tracking_corrections_v2(
 current_setting('test.product_order_ship')::uuid)$q$,'P0001','admin_required','member cannot read correction history');
select is((select event_type from public.member_product_delivery_timeline_v2(
 current_setting('test.product_order_ship')::uuid) limit 1),'tracking_corrected','member sees the time of a tracking correction');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select is((select count(*) from public.member_product_delivery_timeline_v2(
 current_setting('test.product_order_ship')::uuid)),0::bigint,'another account cannot see correction events');
select is((select tracking_reference from public.admin_enterprise_product_delivery_page_v2(
 'exceptions','GROUP-1',0,25)),'GROUP-2','previous tracking lookup shows the current tracking number');
reset role;
select ok(not has_function_privilege('anon','public.admin_record_product_return_installment_v2(uuid,uuid,text,text,jsonb)','EXECUTE'),
 'anonymous cannot record return installments');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select set_config('test.installment_order',public.member_checkout_enterprise_products_v2(
 'af800000-0000-4000-8000-000000000098',
 jsonb_build_array(jsonb_build_object('reward_id',current_setting('test.preview_reward')::uuid,'quantity',2,'point_cost',75)),
 '測試收件人','0912345678','台北市測試路 1 號',0)::text,true);
reset role;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.admin_update_enterprise_product_order_v2(current_setting('test.installment_order')::uuid,'dispatch','GROUP-RETURN');
select public.admin_record_product_delivery_event_v2(current_setting('test.installment_order')::uuid,
 'afb00000-0000-4000-8000-000000000098','delivery_exception','已確認可受理退件',null);
select set_config('test.installment_event',id,true)
 from public.admin_product_delivery_history_v2(current_setting('test.installment_order')::uuid) limit 1;
select set_config('test.installment_items',jsonb_build_array(jsonb_build_object(
 'reservation_id',reservation_id,'batch_source',batch_source,'batch_id',batch_id,'quantity',1,'restocked',1))::text,true)
 from public.admin_product_return_quantities_v2(current_setting('test.installment_order')::uuid);
select set_config('test.installment_stock',available_quantity::text,true)
 from public.enterprise_reward_stock_v2 where receipt_id='af400000-0000-4000-8000-000000000001';

create function pg_temp.record_installment(p_operation uuid,p_expected text,p_items jsonb default null)
returns void language sql as $$
 select public.admin_record_product_return_installment_v2(current_setting('test.installment_order')::uuid,
   p_operation,'實際收到並驗收',p_expected,coalesce(p_items,current_setting('test.installment_items')::jsonb))
$$;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select pg_temp.record_installment(
 'afb00000-0000-4000-8000-000000000021',current_setting('test.installment_event'))$q$,
 'P0001','admin_required','member cannot record an installment for their order');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select throws_ok($q$select pg_temp.record_installment(
 'afb00000-0000-4000-8000-000000000021',current_setting('test.installment_event'),
 current_setting('test.installment_items')::jsonb || jsonb_set(current_setting('test.installment_items')::jsonb,
 '{0,batch_id}','"afb00000-0000-4000-8000-000000000099"'))$q$,
 'P0001','invalid_product_return_selection','foreign batch causes the entire installment to roll back');
select is((select returned from public.admin_product_return_quantities_v2(current_setting('test.installment_order')::uuid)),
 0,'rollback leaves the initial batch fully returnable');
select lives_ok($q$select pg_temp.record_installment(
 'afb00000-0000-4000-8000-000000000021',current_setting('test.installment_event'))$q$,
 'the first of two units can return to the original batch');
select lives_ok($q$select pg_temp.record_installment(
 'afb00000-0000-4000-8000-000000000021',current_setting('test.installment_event'))$q$,
 'resending the first installment is idempotent');
select throws_ok($q$select pg_temp.record_installment(
 'afb00000-0000-4000-8000-000000000022',current_setting('test.installment_event'))$q$,
 'P0001','product_delivery_event_changed','another operation using the same prior version is rejected');
select is((select status from public.admin_enterprise_product_delivery_page_v2('returns','GROUP-RETURN',0,25)),
 'return_installment','installment still appears in the return work queue');
select set_config('test.installment_next',id,true)
 from public.admin_product_delivery_history_v2(current_setting('test.installment_order')::uuid) limit 1;
select throws_ok($q$select pg_temp.record_installment(
 'afb00000-0000-4000-8000-000000000022',current_setting('test.installment_next'),
 jsonb_set(current_setting('test.installment_items')::jsonb,'{0,quantity}','2'))$q$,
 'P0001','invalid_product_return_selection','cannot return more than the remaining original units');
select is((select count(*) from public.member_product_return_quantities_v2(current_setting('test.installment_order')::uuid)),
 0::bigint,'member quantity endpoint does not expose another account order');
select lives_ok($q$select pg_temp.record_installment(
 'afb00000-0000-4000-8000-000000000022',current_setting('test.installment_next'),
 jsonb_set(current_setting('test.installment_items')::jsonb,'{0,restocked}','0'))$q$,
 'second installment can refund and hold the remaining unit');
select is((select returned-restocked from public.admin_product_return_quantities_v2(current_setting('test.installment_order')::uuid)),
 1,'exactly one returned unit was held');
select is((select count(*) from public.admin_enterprise_product_delivery_page_v2('returns','GROUP-RETURN',0,25)),
 0::bigint,'fully returned order leaves the return work queue');
select set_config('request.jwt.claims','{"sub":"af100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is((select remaining from public.member_product_return_quantities_v2(current_setting('test.installment_order')::uuid)),
 0::bigint,'owner sees zero remaining returnable units');
select is((select point_refunds->0->'items' from public.member_enterprise_product_order_history_v2()
 where order_id=current_setting('test.installment_order')::uuid),
 '[{"title":"Physical intake fixture","quantity":2,"points":150}]'::jsonb,
 'member history combines both paid refunds into the purchased item');
reset role;
select is((select available_quantity from public.enterprise_reward_stock_v2
 where receipt_id='af400000-0000-4000-8000-000000000001'),
 current_setting('test.installment_stock')::int+1,'only the approved unit re-enters the original stock once');
select is((select sum(t.points) from private.enterprise_product_return_items_v2 i
 join private.enterprise_product_delivery_events_v2 e on e.id=i.event_id
 join private.enterprise_product_points_v2 p on p.reservation_id=i.reservation_id
 join public.point_transactions t on t.source_type='enterprise_product_installment_refund_v2'
  and t.source_id=i.id and t.expires_at is not distinct from p.points_expires_at
 where e.order_id=current_setting('test.installment_order')::uuid),
 150::bigint,'all installment points use the original expiry and exactly match the spend');

select * from finish();
rollback;
