begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(62);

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
create function pg_temp.verify_preissued(
  p_plan uuid default 'ac300000-0000-4000-8000-000000000001',
  p_operation uuid default 'ac400000-0000-4000-8000-000000000002',
  p_code text default 'Synthetic-provider-code',
  p_expires date default '2099-12-31'
) returns uuid language sql as $$
  select public.admin_verify_preissued_service_voucher_v2(p_plan,p_operation,p_code,p_expires,'Provider verification');
$$;
select ok(not has_function_privilege('anon','public.admin_verify_preissued_service_voucher_v2(uuid,uuid,text,date,text)','EXECUTE'),'anon cannot verify preissued credentials');
select ok(not has_table_privilege('authenticated','private.enterprise_preissued_service_credentials_v2','SELECT'),'authenticated cannot read provider credentials directly');
select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select pg_temp.verify_preissued()','P0001','admin_required','member cannot verify preissued credentials');
select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select throws_ok($q$select pg_temp.verify_preissued(p_expires=>'2000-01-01')$q$,
 'P0001','preissued_service_voucher_expired','expired preissued credential denied');
select throws_ok($q$select pg_temp.verify_preissued(p_plan=>'ac300000-0000-4000-8000-000000000002')$q$,
 'P0001','service_plan_not_eligible','unapproved commitment cannot accept provider credentials');
select is(pg_temp.verify_preissued(),'ac400000-0000-4000-8000-000000000002'::uuid,'admin registers one preissued credential');
select is(pg_temp.verify_preissued(),'ac400000-0000-4000-8000-000000000002'::uuid,'identical request can retry');
select throws_ok($q$select pg_temp.verify_preissued(p_code=>'Changed')$q$,'P0001',
 'service_verification_request_mismatch','changed retry denied');
select throws_ok($q$select pg_temp.verify_preissued(p_operation=>'ac400000-0000-4000-8000-000000000003')$q$,
 'P0001','preissued_service_voucher_duplicate','another request cannot register the same provider code');
select is((select count(*) from public.admin_confirmed_service_receipts_v2() where receipt_id='ac400000-0000-4000-8000-000000000002'),
 1::bigint,'verified unexpired credential is available for intake');
reset role;
select is((select count(*) from public.enterprise_share_receipts
 where id in ('ac400000-0000-4000-8000-000000000002','ac400000-0000-4000-8000-000000000003')
   and kind='preissued_voucher' and quantity=1 and reference_note is null),1::bigint,'only one verified receipt exists without secret metadata');
select is((select note from public.audit_logs where action='preissued_service_voucher_verified_v2'
   and subject_id='ac400000-0000-4000-8000-000000000002'),
 'ac300000-0000-4000-8000-000000000001','audit records the commitment without provider code');
select ok(not has_function_privilege('anon','public.member_reveal_preissued_service_credential_v2(uuid)','EXECUTE'),
 'anon cannot reveal a credential');
set local role authenticated;
select lives_ok($q$select public.admin_confirmed_service_intake_v2(
 'ac400000-0000-4000-8000-000000000002','ac500000-0000-4000-8000-000000000001','appointment','Book with provider','One appointment')$q$,
 'admin intakes the verified credential');
select lives_ok($q$select public.admin_confirmed_service_intake_v2(
 'ac400000-0000-4000-8000-000000000002','ac500000-0000-4000-8000-000000000001','appointment','Book with provider','One appointment')$q$,
 'admin intake retry reuses the voucher');
reset role;
select is((select valid_until from public.enterprise_service_vouchers
 where id='ac500000-0000-4000-8000-000000000001'),'2099-12-31'::date,'voucher uses provider expiry');
select is((select count(*) from private.enterprise_service_available_vouchers_v2
 where voucher_id='ac500000-0000-4000-8000-000000000001'),1::bigint,'verified draft appears in controlled availability');

insert into private.enterprise_service_issuances_v2(id,user_id,request_id,reward_id,points,points_expires_at)
select 'ac600000-0000-4000-8000-000000000001','ac100000-0000-4000-8000-000000000002',
 'ac600000-0000-4000-8000-000000000002',reward_id,50,now()+interval '1 day'
from public.enterprise_service_catalog_v2 where receipt_id='ac400000-0000-4000-8000-000000000002';
insert into public.enterprise_service_assignments_v2(voucher_id,issuance_id)
values ('ac500000-0000-4000-8000-000000000001','ac600000-0000-4000-8000-000000000001');
update public.enterprise_service_vouchers set status='reserved' where id='ac500000-0000-4000-8000-000000000001';
update public.enterprise_service_vouchers set status='issued' where id='ac500000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($q$select public.member_reveal_preissued_service_credential_v2('ac600000-0000-4000-8000-000000000001')$q$,
 'P0001','preissued_service_credential_unavailable','administrator without ownership cannot reveal code');
select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select ok((select preissued from public.member_enterprise_service_voucher_details_v3()),'member sees the preissued flag');
select is(public.member_reveal_preissued_service_credential_v2('ac600000-0000-4000-8000-000000000001'),
 'Synthetic-provider-code','owner can explicitly reveal usable credential');
reset role;
select throws_ok($q$update public.enterprise_service_vouchers set status='cancelled'
 where id='ac500000-0000-4000-8000-000000000001'$q$,
 'P0001','preissued_service_credential_already_revealed','disclosed provider credential cannot be blindly cancelled');
select ok(not has_table_privilege('authenticated','private.enterprise_service_provider_refund_checks_v2','SELECT'),
 'provider refund evidence is not directly readable');
create function pg_temp.refund_preissued(p_reference text default 'Provider response A',p_confirmed boolean default true)
returns integer language sql as $$
  select refunded_points from public.admin_refund_verified_preissued_service_v2(
    'ac600000-0000-4000-8000-000000000001',p_reference,p_confirmed);
$$;
set local role authenticated;
select throws_ok('select pg_temp.refund_preissued()','P0001','admin_required','member cannot approve refund');
select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select throws_ok('select pg_temp.refund_preissued(p_confirmed=>false)','P0001',
 'service_provider_refund_evidence_required','provider void confirmation is mandatory');
select throws_ok('select pg_temp.refund_preissued()','P0001','service_spend_mismatch','refund cannot proceed without original spend');
reset role;
select is((select count(*) from private.enterprise_service_provider_refund_checks_v2),0::bigint,
 'failed refund rolls back provider check');

insert into public.point_transactions(user_id,tx_type,points,source_type,source_id,expires_at)
select i.user_id,'spend',-i.points,'enterprise_service_spend_v2',i.id,i.points_expires_at
from private.enterprise_service_issuances_v2 i where i.id='ac600000-0000-4000-8000-000000000001';
set local role authenticated;
select is(pg_temp.refund_preissued(),50,'verified provider cancellation refunds original spend');
select is(pg_temp.refund_preissued(),50,'identical request safely returns refund receipt');
select throws_ok($q$select pg_temp.refund_preissued('Changed reference')$q$,'P0001',
 'service_provider_refund_evidence_mismatch','retry cannot alter verification evidence');
select is((select provider_reference from public.admin_enterprise_service_issuance_details_v3()
 where issuance_id='ac600000-0000-4000-8000-000000000001'),'Provider response A','admin can reload evidence');
select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($q$select public.member_reveal_preissued_service_credential_v2('ac600000-0000-4000-8000-000000000001')$q$,
 'P0001','preissued_service_credential_unavailable','refunded owner cannot reveal credential');
reset role;
select is((select count(*) from public.point_transactions t
 join private.enterprise_service_issuances_v2 i on i.id=t.source_id
 where i.id='ac600000-0000-4000-8000-000000000001' and t.source_type='enterprise_service_refund_v2'
   and t.points=50 and t.expires_at=i.points_expires_at),1::bigint,'refund preserves original expiry and is recorded once');
select ok(not has_function_privilege('anon','public.member_record_service_delivery_v2(uuid,text)','EXECUTE'),
 'anonymous accounts cannot report delivery');
select ok(not has_table_privilege('authenticated','private.enterprise_service_delivery_reviews_v2','SELECT'),
 'delivery evidence cannot be read directly');

select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.admin_confirmed_service_intake_v2(
 'ac400000-0000-4000-8000-000000000001','ac500000-0000-4000-8000-000000000002','appointment','Book first','Second appointment');
insert into private.enterprise_service_issuances_v2(id,user_id,request_id,reward_id,points,points_expires_at)
select 'ac600000-0000-4000-8000-000000000003','ac100000-0000-4000-8000-000000000002',
 'ac600000-0000-4000-8000-000000000004',reward_id,50,now()+interval '1 day'
from public.enterprise_service_catalog_v2 where receipt_id='ac400000-0000-4000-8000-000000000001';
insert into public.enterprise_service_assignments_v2(voucher_id,issuance_id)
values ('ac500000-0000-4000-8000-000000000002','ac600000-0000-4000-8000-000000000003');
update public.enterprise_service_vouchers set status='reserved' where id='ac500000-0000-4000-8000-000000000002';
update public.enterprise_service_vouchers set status='issued' where id='ac500000-0000-4000-8000-000000000002';

create function pg_temp.record_delivery(p_note text default null) returns void language sql as $$
  select public.member_record_service_delivery_v2('ac600000-0000-4000-8000-000000000003',p_note);
$$;
create function pg_temp.resolve_delivery(p_note text default 'Agreed replacement') returns void language sql as $$
  select public.admin_resolve_service_delivery_dispute_v2('ac600000-0000-4000-8000-000000000003',p_note);
$$;
select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select pg_temp.record_delivery()','P0001','service_delivery_unavailable','issued voucher is not yet eligible');
reset role;
update public.enterprise_service_vouchers set status='redeemed' where id='ac500000-0000-4000-8000-000000000002';
set local role authenticated;
select is((select delivery_status from public.member_enterprise_service_voucher_details_v4()
 where issuance_id='ac600000-0000-4000-8000-000000000003'),'pending','redemption alone leaves delivery pending');
select lives_ok('select pg_temp.record_delivery()','owner can confirm delivery');
select lives_ok('select pg_temp.record_delivery()','confirmation retries safely');
select lives_ok($q$select pg_temp.record_delivery('Service was incomplete')$q$,'owner can later raise a delivery dispute');
select lives_ok($q$select pg_temp.record_delivery('Service was incomplete')$q$,'identical dispute retry succeeds');
select throws_ok('select pg_temp.resolve_delivery()','P0001','admin_required','member cannot resolve own dispute');
select throws_ok('select public.admin_enterprise_service_issuance_details_v4()','P0001','admin_required','member cannot read admin queue');
select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select throws_ok('select pg_temp.record_delivery()','P0001','service_delivery_unavailable','non-owner cannot confirm delivery');
select is((select dispute_note from public.admin_enterprise_service_issuance_details_v4()
 where issuance_id='ac600000-0000-4000-8000-000000000003'),'Service was incomplete','admin sees dispute evidence');
select lives_ok('select pg_temp.resolve_delivery()','admin records outcome');
select lives_ok('select pg_temp.resolve_delivery()','identical outcome retry succeeds');
select throws_ok($q$select pg_temp.resolve_delivery('Changed outcome')$q$,'P0001',
 'service_delivery_dispute_already_resolved','case result cannot be overwritten');
select set_config('request.jwt.claims','{"sub":"ac100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is((select resolution_note from public.member_enterprise_service_voucher_details_v4()
 where issuance_id='ac600000-0000-4000-8000-000000000003'),'Agreed replacement','owner sees resolution');
reset role;
select is((select count(*) from public.audit_logs where subject_id='ac600000-0000-4000-8000-000000000003'
 and action in ('enterprise_service_delivery_confirmed_v2','enterprise_service_delivery_disputed_v2','enterprise_service_delivery_dispute_resolved_v2')),
 3::bigint,'duplicate actions do not create additional audit events');
select * from finish();
rollback;
