begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(106);

insert into auth.users(id) values ('aa100000-0000-4000-8000-000000000001');
insert into public.enterprises(id,tax_id,legal_name)
values ('aa200000-0000-4000-8000-000000000001','98324567','Service intake fixture');
insert into public.enterprise_share_plans(
  id,enterprise_id,period_year,resource_type,title,approved_points,committed_quantity,status,valid_from,valid_until
)
values (
  'aa300000-0000-4000-8000-000000000001','aa200000-0000-4000-8000-000000000001',
  2026,'service','Service intake fixture',50,5,'accepted','2026-12-01','2027-12-31'
);
insert into public.enterprise_share_receipts(id,plan_id,quantity,kind,verified_at,verified_by)
values
  ('aa400000-0000-4000-8000-000000000001','aa300000-0000-4000-8000-000000000001',1,
   'confirmed_service_capacity',now(),'aa100000-0000-4000-8000-000000000001'),
  ('aa400000-0000-4000-8000-000000000002','aa300000-0000-4000-8000-000000000001',1,
   'confirmed_service_capacity',null,null);
insert into public.reward_catalog(id,enterprise_id,category,title,point_cost,fulfillment_type)
select ('aa500000-0000-4000-8000-00000000000'||n)::uuid,
  'aa200000-0000-4000-8000-000000000001','daily','Service fixture',
  case when n=3 then 51 else 50 end,'service'
from generate_series(1,3) n;

create function pg_temp.intake(
  p_operation uuid, p_receipt uuid default 'aa400000-0000-4000-8000-000000000001',
  p_reward uuid default 'aa500000-0000-4000-8000-000000000001',
  p_booking text default 'Book in advance'
)
returns uuid language sql as $$
  select public.enterprise_confirmed_service_intake_v2(
    p_receipt,p_reward,p_operation,'aa100000-0000-4000-8000-000000000001',
    'appointment',p_booking,'One appointment'
  )
$$;

select throws_ok($q$select pg_temp.intake('aa600000-0000-4000-8000-000000000001',
  'aa400000-0000-4000-8000-000000000002')$q$,'P0001','Service receipt not eligible','unverified capacity rejected');
select throws_ok($q$select pg_temp.intake('aa600000-0000-4000-8000-000000000001',
  p_reward=>'aa500000-0000-4000-8000-000000000003')$q$,'P0001','Service catalog item not eligible','points must match');
select throws_ok($q$select pg_temp.intake('aa600000-0000-4000-8000-000000000001',
  p_booking=>' ')$q$,'P0001','Invalid service intake details','booking conditions required');
select is((select count(*) from public.enterprise_service_catalog_v2
  where receipt_id in ('aa400000-0000-4000-8000-000000000001','aa400000-0000-4000-8000-000000000002')),
  0::bigint,'failed intake leaves no catalog mapping');

select is(pg_temp.intake('aa600000-0000-4000-8000-000000000001'),
  'aa600000-0000-4000-8000-000000000001'::uuid,'verified service enters inventory');
select is(pg_temp.intake('aa600000-0000-4000-8000-000000000001'),
  'aa600000-0000-4000-8000-000000000001'::uuid,'identical retry returns original voucher');
select throws_ok($q$select pg_temp.intake('aa600000-0000-4000-8000-000000000001',
  p_booking=>'Changed conditions')$q$,'P0001','Service intake request mismatch','retry cannot change terms');
select throws_ok($q$select pg_temp.intake('aa600000-0000-4000-8000-000000000002',
  p_reward=>'aa500000-0000-4000-8000-000000000002')$q$,'P0001','Service receipt already mapped','receipt cannot change catalog');
select throws_ok($q$select pg_temp.intake('aa600000-0000-4000-8000-000000000002')$q$,
  'P0001','Verified service capacity exhausted','cannot exceed verified quantity');
select ok((select status='available' and serial_number<>id::text and redeemed_at is null
  and valid_from='2026-12-01'::date and valid_until='2027-12-31'::date
  from public.enterprise_service_vouchers where id='aa600000-0000-4000-8000-000000000001'),
  'voucher inherits dates and receives a separate serial without being issued');
select ok(not has_function_privilege(role_name,
  'public.enterprise_confirmed_service_intake_v2(uuid,uuid,uuid,uuid,text,text,text)','EXECUTE'),
  role_name || ' cannot invoke internal intake')
from unnest(array['anon','authenticated','service_role']) as roles(role_name);

update public.enterprise_share_plans
set valid_from=(now() at time zone 'Asia/Taipei')::date-1,valid_until=(now() at time zone 'Asia/Taipei')::date+2
where id='aa300000-0000-4000-8000-000000000001';
update public.enterprise_service_vouchers
set valid_from=(now() at time zone 'Asia/Taipei')::date-1,valid_until=(now() at time zone 'Asia/Taipei')::date
where id='aa600000-0000-4000-8000-000000000001';
select is(private.lock_enterprise_service_voucher_v2('aa500000-0000-4000-8000-000000000001'),
 'aa600000-0000-4000-8000-000000000001'::uuid,'voucher remains selectable through its final Taiwan calendar day');
update public.enterprise_service_vouchers
set valid_until=(now() at time zone 'Asia/Taipei')::date-1 where id='aa600000-0000-4000-8000-000000000001';
select is(private.lock_enterprise_service_voucher_v2('aa500000-0000-4000-8000-000000000001'),
 null::uuid,'expired voucher is not selected');
select ok(not has_function_privilege('authenticated','private.lock_enterprise_service_voucher_v2(uuid)','EXECUTE'),
 'members cannot invoke internal inventory selector');
select ok(not has_table_privilege('authenticated','private.enterprise_service_available_vouchers_v2','SELECT'),
 'members cannot read internal inventory view');
update public.enterprise_service_vouchers set valid_until=(now() at time zone 'Asia/Taipei')::date
where id='aa600000-0000-4000-8000-000000000001';
insert into public.memberships(user_id,membership_type,status)
values ('aa100000-0000-4000-8000-000000000001','annual','active');
insert into private.membership_register(user_id,membership_year,membership_type,full_name,member_since,confirmed_by)
values ('aa100000-0000-4000-8000-000000000001',extract(year from now() at time zone 'Asia/Taipei')::int,'annual',
 'Service issuance fixture',(now() at time zone 'Asia/Taipei')::date,'aa100000-0000-4000-8000-000000000001');
create function pg_temp.issue_service(p_points integer)
returns uuid language sql as $$
 select private.issue_enterprise_service_voucher_v2(
 'aa100000-0000-4000-8000-000000000001','aa700000-0000-4000-8000-000000000001',
 'aa500000-0000-4000-8000-000000000001',p_points)
$$;
select throws_ok('select pg_temp.issue_service(50)','P0001','insufficient_points','wallet must cover service');
insert into public.point_transactions(user_id,tx_type,points,source_type)
values ('aa100000-0000-4000-8000-000000000001','earn',100,'test');
select throws_ok('select pg_temp.issue_service(49)','P0001','service_points_changed','quoted points must match');
select set_config('test.service_issuance',pg_temp.issue_service(50)::text,true);
select is(pg_temp.issue_service(50),current_setting('test.service_issuance')::uuid,'retry returns original issuance');
select is((select status::text from public.enterprise_service_vouchers where id='aa600000-0000-4000-8000-000000000001'),
 'issued','verified voucher is issued');
select is((select sum(points) from public.point_transactions
 where source_type='enterprise_service_spend_v2' and source_id=current_setting('test.service_issuance')::uuid),
 -50::bigint,'only one debit is recorded');
select ok(not has_function_privilege('authenticated','private.issue_enterprise_service_voucher_v2(uuid,uuid,uuid,integer)','EXECUTE'),
 'members cannot directly issue a service voucher');
select set_config('request.jwt.claims','{"sub":"aa100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
-- Exercise a future appointment using the real preview gate and member RPCs.
update public.enterprises set status='approved' where id='aa200000-0000-4000-8000-000000000001';
insert into private.enterprise_service_redemption_preview_v2(enterprise_id) values ('aa200000-0000-4000-8000-000000000001');
insert into private.enterprise_service_member_preview_v2(user_id) values ('aa100000-0000-4000-8000-000000000001');
update public.enterprise_service_vouchers
set valid_from=(now() at time zone 'Asia/Taipei')::date+1,valid_until=(now() at time zone 'Asia/Taipei')::date+2
where id='aa600000-0000-4000-8000-000000000001';
create function pg_temp.book_future_service(p_days integer)
returns void language sql as $$
  select public.member_request_service_booking_v2(current_setting('test.service_issuance')::uuid,
    'aa700000-0000-4000-8000-000000000010',
    (((now() at time zone 'Asia/Taipei')::date+p_days)+time '12:00') at time zone 'Asia/Taipei')
$$;
set local role authenticated;
select ok((select booking_enabled and serial_number is null from public.member_enterprise_service_voucher_details_v2()
 where issuance_id=current_setting('test.service_issuance')::uuid),'future voucher can book while serial remains hidden');
select throws_ok('select pg_temp.book_future_service(3)','P0001','invalid_booking_time','booking beyond validity is refused');
select lives_ok('select pg_temp.book_future_service(1)','member books in advance inside validity');
select lives_ok('select pg_temp.book_future_service(1)','same booking retry is idempotent');
select is((select status from public.member_service_booking_schedule_v2()
 where issuance_id=current_setting('test.service_issuance')::uuid and is_current),'pending','member sees submitted booking');
select lives_ok($q$select public.member_withdraw_service_booking_v2(current_setting('test.service_issuance')::uuid,
 'aa700000-0000-4000-8000-000000000010')$q$,'member can withdraw the booking');
select is((select status from public.member_service_booking_schedule_v2()
 where issuance_id=current_setting('test.service_issuance')::uuid and is_current),'withdrawn','withdrawal is visible to member');
select is((select status from public.member_enterprise_service_voucher_details_v2()
 where issuance_id=current_setting('test.service_issuance')::uuid),'issued','withdrawal preserves the voucher');
reset role;
insert into private.enterprise_service_slots_v2(id,reward_id,starts_at,capacity)
values('aa800000-0000-4000-8000-000000000001','aa500000-0000-4000-8000-000000000001',
 (((now() at time zone 'Asia/Taipei')::date+1)+time '12:00') at time zone 'Asia/Taipei',1);
set local role authenticated;
select public.member_book_service_slot_v2(current_setting('test.service_issuance')::uuid,
 'aa800000-0000-4000-8000-000000000001','aa800000-0000-4000-8000-000000000011');
select is((select remaining from public.member_service_slots_v2(current_setting('test.service_issuance')::uuid)),
 0::bigint,'confirmed booking takes the only seat');
select set_config('request.jwt.claims','{"sub":"aa100000-0000-4000-8000-000000000099","role":"authenticated"}',true);
select throws_ok($q$select public.member_withdraw_service_booking_v2(current_setting('test.service_issuance')::uuid,
 'aa800000-0000-4000-8000-000000000011')$q$,'P0001','service_booking_unavailable','another account cannot withdraw the seat');
select set_config('request.jwt.claims','{"sub":"aa100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select lives_ok($q$select public.member_withdraw_service_booking_v2(current_setting('test.service_issuance')::uuid,
 'aa800000-0000-4000-8000-000000000011')$q$,'owner can withdraw a future fixed slot');
select lives_ok($q$select public.member_withdraw_service_booking_v2(current_setting('test.service_issuance')::uuid,
 'aa800000-0000-4000-8000-000000000011')$q$,'withdrawal retry uses history without releasing another seat');
select is((select remaining from public.member_service_slots_v2(current_setting('test.service_issuance')::uuid)),
 1::bigint,'withdrawal releases the seat');
select ok(exists(select 1 from public.member_service_booking_schedule_v2()
  where request_id='aa800000-0000-4000-8000-000000000011' and status='withdrawn' and not is_current
    and slot_id='aa800000-0000-4000-8000-000000000001'),'history retains the original slot');
select lives_ok($q$select public.member_book_service_slot_v2(current_setting('test.service_issuance')::uuid,
 'aa800000-0000-4000-8000-000000000001','aa800000-0000-4000-8000-000000000012')$q$,
 'voucher can rebook the released seat');
select lives_ok($q$select public.member_withdraw_service_booking_v2(current_setting('test.service_issuance')::uuid,
 'aa800000-0000-4000-8000-000000000011')$q$,'historical retry leaves the new booking in place');
select is((select remaining from public.member_service_slots_v2(current_setting('test.service_issuance')::uuid)),
 0::bigint,'historical retry cannot release a new reservation');
reset role;
update private.enterprise_service_slots_v2 set starts_at=now()-interval '1 minute'
where id='aa800000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($q$select public.member_withdraw_service_booking_v2(current_setting('test.service_issuance')::uuid,
 'aa800000-0000-4000-8000-000000000012')$q$,'P0001','service_slot_unavailable','slot may not be withdrawn after its start');
reset role;
select is((select count(*) from public.audit_logs where action='service_booking_withdrawn'
 and subject_id='aa800000-0000-4000-8000-000000000011'),1::bigint,'fixed slot withdrawal is recorded once');
delete from private.enterprise_service_bookings_v2 where issuance_id=current_setting('test.service_issuance')::uuid;
-- The later legacy cases exercise an account with no remaining booking records.
delete from private.enterprise_service_booking_history_v2
 where issuance_id=current_setting('test.service_issuance')::uuid
   and request_id in ('aa700000-0000-4000-8000-000000000010','aa800000-0000-4000-8000-000000000011');
delete from private.enterprise_service_member_preview_v2 where user_id='aa100000-0000-4000-8000-000000000001';
delete from private.enterprise_service_redemption_preview_v2 where enterprise_id='aa200000-0000-4000-8000-000000000001';

select throws_ok($q$select private.cancel_enterprise_service_issuance_v2(current_setting('test.service_issuance')::uuid)$q$,
 'P0001','admin_required','non-admin cannot cancel service');
insert into public.admin_roles(user_id,role_key) values ('aa100000-0000-4000-8000-000000000001','admin');
select is((select refunded_points from public.admin_cancel_service_issuance_receipt_v2(
 current_setting('test.service_issuance')::uuid)),50,'admin cancellation returns the credited points');
select lives_ok($q$select private.cancel_enterprise_service_issuance_v2(current_setting('test.service_issuance')::uuid)$q$,
 'cancellation can be retried');
select is((select count(*) from public.point_transactions
 where source_type='enterprise_service_refund_v2' and source_id=current_setting('test.service_issuance')::uuid
 and points=50 and expires_at=(select points_expires_at from private.enterprise_service_issuances_v2
 where id=current_setting('test.service_issuance')::uuid)),1::bigint,'exactly one refund at original expiry');
select is((select status::text from public.enterprise_service_vouchers where id='aa600000-0000-4000-8000-000000000001'),
 'cancelled','cancelled voucher cannot return to inventory');
select ok(not has_function_privilege('authenticated','private.redeem_enterprise_service_serial_v2(text)','EXECUTE'),
 'internal serial redemption is unavailable to authenticated clients');
select throws_ok($q$select private.redeem_enterprise_service_serial_v2(
 (select serial_number from public.enterprise_service_vouchers where id='aa600000-0000-4000-8000-000000000001'))$q$,
 'P0001','service_voucher_unavailable','cancelled voucher and unauthorized staff receive the same rejection');
select ok(not has_function_privilege('anon','public.member_enterprise_service_vouchers_v2()','EXECUTE'),
 'anonymous clients cannot access voucher history');
set local role authenticated;
select throws_ok($q$select public.member_issue_enterprise_service_offer_v2(
 'aa700000-0000-4000-8000-000000000001','aa500000-0000-4000-8000-000000000001',50,repeat('0',64))$q$,
 'P0001','service_checkout_closed','member service checkout defaults to closed');
select is((select status from public.member_enterprise_service_vouchers_v2()
 where issuance_id=current_setting('test.service_issuance')::uuid),'cancelled','member sees own cancelled voucher');
select is((select serial_number from public.member_enterprise_service_vouchers_v2()
 where issuance_id=current_setting('test.service_issuance')::uuid),null::text,'cancelled voucher serial is hidden');
reset role;
select ok(not has_function_privilege('anon','public.member_request_service_booking_v2(uuid,uuid,timestamptz)','EXECUTE'),
 'anonymous callers cannot request bookings');
select ok(not has_table_privilege('authenticated','private.enterprise_service_bookings_v2','SELECT'),
 'authenticated users cannot select raw booking rows');
set local role authenticated;
select throws_ok($q$select public.member_request_service_booking_v2(current_setting('test.service_issuance')::uuid,
 'aa700000-0000-4000-8000-000000000002',now()+interval '1 hour')$q$,
 'P0001','service_booking_unavailable','cancelled voucher cannot be booked');
select is((select count(*) from public.partner_service_booking_queue_v2()),0::bigint,
 'partner booking queue starts closed');
reset role;
select ok(not has_function_privilege('anon','public.admin_set_service_redemption_staff_v2(uuid,uuid,boolean)','EXECUTE'),
 'anonymous users cannot manage staff');
select is((select enterprise_id from public.admin_service_redemption_staff_v2('98324567')),
 'aa200000-0000-4000-8000-000000000001'::uuid,'admin can find enterprise by exact tax ID');
select throws_ok($q$select public.admin_set_service_redemption_staff_v2(
 'aa200000-0000-4000-8000-000000000001','aa100000-0000-4000-8000-000000000001',true)$q$,
 'P0001','service_staff_ineligible','enterprise membership is mandatory');
select lives_ok($q$select public.admin_set_service_redemption_staff_v2(
 'aa200000-0000-4000-8000-000000000001','aa100000-0000-4000-8000-000000000001',false)$q$,
 'repeated revocation is safe');
select is((select count(*) from public.audit_logs where action='service_staff_revoked_v2'
 and subject_id='aa200000-0000-4000-8000-000000000001/aa100000-0000-4000-8000-000000000001'),
 0::bigint,'no-op revocation does not add audit events');
select ok(not has_table_privilege('authenticated','private.approved_service_redemption_preview_v2','SELECT'),
 'effective preview view is private');
insert into private.enterprise_service_redemption_preview_v2(enterprise_id) values ('aa200000-0000-4000-8000-000000000001');
select is((select count(*) from private.approved_service_redemption_preview_v2
 where enterprise_id='aa200000-0000-4000-8000-000000000001'
 and enterprise_id in (select id from public.enterprises where status<>'approved')),
 0::bigint,'unapproved enterprises never enter effective preview');
select ok(exists(select 1 from pg_catalog.pg_trigger where tgname='revoke_departed_service_staff_v2'
 and tgrelid='public.enterprise_users'::regclass and not tgisinternal),'membership changes are wired to revoke grants');
select ok(not has_function_privilege('anon','public.member_withdraw_service_booking_v2(uuid,uuid)','EXECUTE'),
 'anonymous users cannot withdraw a booking');
select ok(not has_table_privilege('authenticated','private.enterprise_service_booking_history_v2','SELECT'),
 'archived bookings are available only through owner-filtered RPC');
set local role authenticated;
select is((select count(*) from public.member_service_booking_details_v2()),0::bigint,
 'member with no booking has empty history');
reset role;
select ok(not has_table_privilege('authenticated','private.enterprise_service_slots_v2','SELECT'),
 'fixed slot inventory cannot be queried directly');
select ok(not has_function_privilege('anon','public.member_book_service_slot_v2(uuid,uuid,uuid)','EXECUTE'),
 'anonymous callers cannot reserve seats');
set local role authenticated;
select is((select count(*) from public.partner_service_slots_v2()),0::bigint,'unauthorized staff sees no slot workspace');
select is((select count(*) from public.member_service_slots_v2(current_setting('test.service_issuance')::uuid)),
 0::bigint,'cancelled voucher cannot see fixed slots');
reset role;
select ok(not has_function_privilege('anon','public.member_reschedule_service_slot_v2(uuid,uuid,uuid,uuid)','EXECUTE'),
 'anonymous callers cannot reschedule');
set local role authenticated;
select throws_ok($q$select public.member_reschedule_service_slot_v2(current_setting('test.service_issuance')::uuid,
 'aa700000-0000-4000-8000-000000000003','aa700000-0000-4000-8000-000000000004','aa700000-0000-4000-8000-000000000005')$q$,
 'P0001','service_booking_unavailable','cancelled voucher cannot be rescheduled');
select is((select count(*) from public.member_service_booking_schedule_v2()),0::bigint,'empty booking schedule is safe to read');
reset role;
select ok(not has_table_privilege('authenticated','private.enterprise_service_stays_v2','SELECT'),
 'stay dates cannot be queried directly');
select ok(not has_function_privilege('anon','public.member_request_service_stay_v2(uuid,uuid,date,date)','EXECUTE'),
 'anonymous callers cannot request lodging');
set local role authenticated;
select is((select count(*) from public.member_service_stays_v2()),0::bigint,'non-lodging vouchers do not appear in stay listing');
reset role;
select ok(not has_function_privilege('authenticated','public.member_issue_enterprise_service_preview_v2(uuid,uuid,integer)','EXECUTE'),
 'checkout without terms confirmation is no longer directly callable');
select ok(not has_function_privilege('anon','public.member_enterprise_service_offers_v2()','EXECUTE'),
 'anonymous clients cannot access the member catalog');
set local role authenticated;
select throws_ok($q$select public.member_issue_enterprise_service_offer_v2(
 'aa700000-0000-4000-8000-000000000001','aa500000-0000-4000-8000-000000000001',50,null)$q$,
 'P0001','service_terms_required','a terms version is required');
reset role;
select ok(not has_function_privilege('anon','public.member_enterprise_service_voucher_details_v2()','EXECUTE'),
 'anonymous callers cannot read voucher dates');
set local role authenticated;
select is((select booking_enabled from public.member_enterprise_service_voucher_details_v2()
 where issuance_id=current_setting('test.service_issuance')::uuid),false,'cancelled voucher cannot make bookings');
select is((select serial_number from public.member_enterprise_service_voucher_details_v2()
 where issuance_id=current_setting('test.service_issuance')::uuid),null::text,'details preserve serial masking');
select set_config('request.jwt.claims','{"sub":"aa100000-0000-4000-8000-000000000099","role":"authenticated"}',true);
select is((select count(*) from public.member_enterprise_service_voucher_details_v2()),0::bigint,'other account cannot see voucher details');
reset role;
select ok(not has_function_privilege('anon','public.partner_redeem_service_receipt_v2(text)','EXECUTE'),
 'anonymous users cannot obtain redemption receipts');
set local role authenticated;
select throws_ok($q$select public.partner_redeem_service_receipt_v2('aa600000-0000-4000-8000-000000000001')$q$,
 'P0001','service_voucher_unavailable','unassigned staff cannot obtain a receipt');
reset role;
-- Issue another verified voucher so cancellation and redemption exercise separate transactions.
insert into auth.users(id) values ('aa100000-0000-4000-8000-000000000002');
insert into public.enterprise_users(enterprise_id,user_id,role)
values ('aa200000-0000-4000-8000-000000000001','aa100000-0000-4000-8000-000000000002','editor');
update public.enterprises set status='approved' where id='aa200000-0000-4000-8000-000000000001';
insert into public.enterprise_share_receipts(id,plan_id,quantity,kind,verified_at,verified_by)
values ('aa400000-0000-4000-8000-000000000003','aa300000-0000-4000-8000-000000000001',1,
  'confirmed_service_capacity',now(),'aa100000-0000-4000-8000-000000000001');
select pg_temp.intake('aa600000-0000-4000-8000-000000000003',
  'aa400000-0000-4000-8000-000000000003');
select set_config('test.receipt_issuance',private.issue_enterprise_service_voucher_v2(
 'aa100000-0000-4000-8000-000000000001','aa700000-0000-4000-8000-000000000021',
 'aa500000-0000-4000-8000-000000000001',50)::text,true);
select set_config('test.receipt_serial',serial_number,true)
 from public.enterprise_service_vouchers where id='aa600000-0000-4000-8000-000000000003';
select set_config('request.jwt.claims','{"sub":"aa100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.admin_set_service_redemption_staff_v2(
 'aa200000-0000-4000-8000-000000000001','aa100000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"aa100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.partner_redeem_service_receipt_v2('aa600000-0000-4000-8000-000000000003')$q$,
 'P0001','service_voucher_unavailable','voucher ID alone is not a redemption credential');
select set_config('test.first_receipt',to_jsonb(receipt)::text,true)
 from public.partner_redeem_service_receipt_v2(current_setting('test.receipt_serial')) receipt;
select ok(current_setting('test.first_receipt')::jsonb->>'redeemed_at' is not null,'authorized staff receives timestamp');
select is((select to_jsonb(receipt) from public.partner_redeem_service_receipt_v2(
 current_setting('test.receipt_serial')) receipt),current_setting('test.first_receipt')::jsonb,'same serial returns identical receipt');
reset role;
select is((select count(*) from public.audit_logs where action='enterprise_service_redeemed_v2'
 and subject_id=current_setting('test.first_receipt')::jsonb->>'assignment_id'),1::bigint,'retry writes no second audit event');
select is((select status::text from public.enterprise_service_vouchers where id='aa600000-0000-4000-8000-000000000003'),
 'redeemed','receipt corresponds to redeemed voucher');
delete from public.enterprise_users where enterprise_id='aa200000-0000-4000-8000-000000000001'
 and user_id='aa100000-0000-4000-8000-000000000002';
set local role authenticated;
select throws_ok($q$select public.partner_redeem_service_receipt_v2(current_setting('test.receipt_serial'))$q$,
 'P0001','service_voucher_unavailable','departed staff cannot replay the receipt');
reset role;
select set_config('request.jwt.claims','{"sub":"aa100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is((select status from public.member_enterprise_service_voucher_details_v2()
 where issuance_id=current_setting('test.receipt_issuance')::uuid),'redeemed','member sees redeemed status');
select is((select serial_number from public.member_enterprise_service_voucher_details_v2()
 where issuance_id=current_setting('test.receipt_issuance')::uuid),null::text,'used serial is hidden from member view');
reset role;
select set_config('test.original_refund_expiry',points_expires_at::text,true),
 set_config('test.original_cancel_time',cancelled_at::text,true)
from private.enterprise_service_issuances_v2 where id=current_setting('test.service_issuance')::uuid;
select ok(not has_function_privilege('anon','public.admin_cancel_service_issuance_receipt_v2(uuid)','EXECUTE'),
 'anonymous callers cannot obtain cancellation receipts');
set local role authenticated;
select results_eq(
 $q$select issuance_id,refunded_points,points_expires_at,cancelled_at
     from public.admin_cancel_service_issuance_receipt_v2(current_setting('test.service_issuance')::uuid)$q$,
 $q$values (current_setting('test.service_issuance')::uuid,50,
    current_setting('test.original_refund_expiry')::timestamptz,
    current_setting('test.original_cancel_time')::timestamptz)$q$,
 'retry returns the same original-expiry refund and cancellation timestamp');
select throws_ok($q$select public.admin_cancel_service_issuance_receipt_v2(current_setting('test.receipt_issuance')::uuid)$q$,
 'P0001','service_voucher_not_cancellable','redeemed vouchers cannot generate cancellation receipts');
reset role;
select set_config('request.jwt.claims','{"sub":"aa100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.admin_cancel_service_issuance_receipt_v2(current_setting('test.service_issuance')::uuid)$q$,
 'P0001','admin_required','non-admin cannot read an existing cancellation receipt');
reset role;
select ok(not has_function_privilege('anon','public.admin_enterprise_service_issuance_details_v2()','EXECUTE'),
 'anonymous users cannot read persisted refund details');
set local role authenticated;
select throws_ok('select public.admin_enterprise_service_issuance_details_v2()','P0001','admin_required','non-admin cannot list refund details');
reset role;
select set_config('request.jwt.claims','{"sub":"aa100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select results_eq(
 $q$select refunded_points,points_expires_at,cancelled_at from public.admin_enterprise_service_issuance_details_v2()
    where issuance_id=current_setting('test.service_issuance')::uuid$q$,
 $q$values (50,current_setting('test.original_refund_expiry')::timestamptz,
     current_setting('test.original_cancel_time')::timestamptz)$q$,'admin readback preserves the original refund receipt');
select is((select refunded_points from public.admin_enterprise_service_issuance_details_v2()
 where issuance_id=current_setting('test.receipt_issuance')::uuid),null::integer,'redeemed voucher has no refund amount');
reset role;
select ok(not has_function_privilege('anon','public.partner_update_service_slot_capacity_v2(uuid,uuid,integer,integer)','EXECUTE'),
 'anonymous callers cannot change fixed slot capacity');
select ok(not has_table_privilege('authenticated','private.enterprise_service_slot_capacity_changes_v2','SELECT'),
 'capacity audit records remain private');
set local role authenticated;
select throws_ok($q$select public.partner_update_service_slot_capacity_v2(
 'aa700000-0000-4000-8000-000000000004','aa700000-0000-4000-8000-000000000009',2,3)$q$,
 'P0001','service_slot_unavailable','unauthorized account cannot adjust capacity');
reset role;
select * from finish();
rollback;
