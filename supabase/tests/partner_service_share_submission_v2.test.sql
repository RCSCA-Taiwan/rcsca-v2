begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(49);

insert into auth.users(id,email,raw_user_meta_data) values
 ('ae100000-0000-4000-8000-000000000001','share-editor@example.invalid','{}'),
 ('ae100000-0000-4000-8000-000000000002','share-viewer@example.invalid','{}'),
 ('ae100000-0000-4000-8000-000000000003','share-admin@example.invalid','{}');
insert into public.admin_roles(user_id,role_key) values ('ae100000-0000-4000-8000-000000000003','admin');
insert into public.enterprises(id,tax_id,legal_name,status) values
 ('ae200000-0000-4000-8000-000000000001','98324571','Submission fixture','approved'),
 ('ae200000-0000-4000-8000-000000000002','98324572','Other fixture','approved');
insert into public.enterprise_users(enterprise_id,user_id,role) values
 ('ae200000-0000-4000-8000-000000000001','ae100000-0000-4000-8000-000000000001','editor'),
 ('ae200000-0000-4000-8000-000000000001','ae100000-0000-4000-8000-000000000002','viewer');

insert into storage.objects(bucket_id,name) values (
 'service-share-photos','ae100000-0000-4000-8000-000000000001/ae700000-0000-4000-8000-000000000001.jpg'
);
insert into storage.objects(bucket_id,name) values
 ('service-share-photos','ae100000-0000-4000-8000-000000000001/ae700000-0000-4000-8000-000000000003.jpg');
create function pg_temp.submit_service(p_enterprise uuid default 'ae200000-0000-4000-8000-000000000001', p_spec text default 'One hour',
 p_photos text[] default array['ae100000-0000-4000-8000-000000000001/ae700000-0000-4000-8000-000000000001.jpg'])
returns uuid language sql as $$
  select public.partner_submit_service_share_with_photos_v2(
    'ae300000-0000-4000-8000-000000000001',p_enterprise,'Fixture service','Photography',p_spec,2027,1,1,500,'Price list',p_photos)
$$;

select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select pg_temp.submit_service('ae200000-0000-4000-8000-000000000002')$q$,
 'P0001','enterprise_editor_required','cannot submit for another company');
select is(jsonb_array_length(public.partner_service_share_workspace_v2()->'enterprises'),1,'workspace only returns own enterprises');
select throws_ok($q$select pg_temp.submit_service(p_photos=>array[
 'ae100000-0000-4000-8000-000000000002/ae700000-0000-4000-8000-000000000001.jpg'
])$q$,'P0001','invalid_service_share_photos','cross-account photo is rejected');
select throws_ok($q$select pg_temp.submit_service(p_photos=>array[
 'ae100000-0000-4000-8000-000000000001/ae700000-0000-4000-8000-000000000002.jpg'
])$q$,'P0001','invalid_service_share_photos','missing photo rolls back the proposal');
select is(pg_temp.submit_service(),'ae300000-0000-4000-8000-000000000001'::uuid,'editor can submit');
select is(pg_temp.submit_service(),'ae300000-0000-4000-8000-000000000001'::uuid,'identical retry returns same ID');
select throws_ok($q$select pg_temp.submit_service(p_photos=>array[]::text[])$q$,
 'P0001','service_share_plan_request_mismatch','retry cannot change submitted photos');
select throws_ok($q$select pg_temp.submit_service(p_spec=>'Two hours')$q$,
 'P0001','service_share_plan_request_mismatch','same request cannot replace content');
reset role;

select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select is(jsonb_array_length(public.partner_service_share_workspace_v2()->'plans'),1,'viewer can read own company submission');
select throws_ok('select pg_temp.submit_service()','P0001','enterprise_editor_required','viewer cannot write');
reset role;

select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000003","role":"authenticated"}',true);
set local role authenticated;
select is(cardinality(public.service_share_photo_paths_v2('ae300000-0000-4000-8000-000000000001')),
 1,'review admin can read submitted photo paths');
select is((select item->>'specification' from jsonb_array_elements(public.admin_service_share_plan_queue_v2()->'plans') item
 where item->>'id'='ae300000-0000-4000-8000-000000000001'),'One hour','submitted specification reaches admin review');
select set_config('test.pre_supplement_version',(
 select item->>'updated_at' from jsonb_array_elements(public.admin_service_share_plan_queue_v2()->'plans') item
 where item->>'id'='ae300000-0000-4000-8000-000000000001'
),true);
select is(public.admin_request_service_share_supplement_v2(
 'ae300000-0000-4000-8000-000000000001','ae400000-0000-4000-8000-000000000001',
 current_setting('test.pre_supplement_version')::timestamptz,'Confirm access dates'
),'ae400000-0000-4000-8000-000000000001'::uuid,'admin requests supplement');
reset role;
select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.partner_resubmit_service_share_with_photos_v2(
 'ae300000-0000-4000-8000-000000000001','ae400000-0000-4000-8000-000000000001','ae500000-0000-4000-8000-000000000001','Weekdays',array['ae100000-0000-4000-8000-000000000001/ae700000-0000-4000-8000-000000000003.jpg']
)$q$,'P0001','enterprise_editor_required','viewer cannot resubmit');
reset role;
select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.partner_resubmit_service_share_with_photos_v2(
 'ae300000-0000-4000-8000-000000000001','ae400000-0000-4000-8000-000000000001',
 'ae500000-0000-4000-8000-000000000001','Weekdays',
 array['ae100000-0000-4000-8000-000000000001/ae700000-0000-4000-8000-000000000002.jpg']
)$q$,'P0001','invalid_service_share_photos','missing supplement photo rolls back resubmission');
select is(public.partner_resubmit_service_share_with_photos_v2(
 'ae300000-0000-4000-8000-000000000001','ae400000-0000-4000-8000-000000000001','ae500000-0000-4000-8000-000000000001','Weekdays',array['ae100000-0000-4000-8000-000000000001/ae700000-0000-4000-8000-000000000003.jpg']
),'ae500000-0000-4000-8000-000000000001'::uuid,'editor resubmits original plan');
select is(public.partner_resubmit_service_share_with_photos_v2(
 'ae300000-0000-4000-8000-000000000001','ae400000-0000-4000-8000-000000000001','ae500000-0000-4000-8000-000000000001','Weekdays',array['ae100000-0000-4000-8000-000000000001/ae700000-0000-4000-8000-000000000003.jpg']
),'ae500000-0000-4000-8000-000000000001'::uuid,'retry returns original result');
select throws_ok($q$select public.partner_resubmit_service_share_with_photos_v2(
 'ae300000-0000-4000-8000-000000000001','ae400000-0000-4000-8000-000000000001',
 'ae500000-0000-4000-8000-000000000001','Weekdays',array[]::text[]
)$q$,'P0001','service_share_supplement_photo_mismatch','retry cannot alter supplement photos');
reset role;
select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000003","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.admin_review_service_share_plan_version_v2(
 'ae300000-0000-4000-8000-000000000001','ae600000-0000-4000-8000-000000000001',
 'approved',50,'Manual',null,null,current_setting('test.pre_supplement_version')::timestamptz
)$q$,'P0001','service_share_plan_changed','stale reviewer cannot approve');
select is(cardinality(public.service_share_photo_paths_v2('ae300000-0000-4000-8000-000000000001')),
 2,'review admin sees both original and supplement photo');
select is((select item->>'supplement_text' from jsonb_array_elements(public.admin_service_share_plan_queue_v2()->'plans') item
 where item->>'id'='ae300000-0000-4000-8000-000000000001'),'Weekdays','supplement returns to review queue');
reset role;
select set_config('request.jwt.claims','{"sub":"ae200000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($q$select public.service_share_photo_paths_v2('ae300000-0000-4000-8000-000000000001')$q$,
 'P0001','service_share_photo_access_required','nonmember cannot obtain paths');
reset role;
insert into public.enterprise_share_plans(id,enterprise_id,resource_type,title,description,period_year,committed_quantity,reference_value_twd)
values ('ae300000-0000-4000-8000-000000000002','ae200000-0000-4000-8000-000000000001','product','Product fixture','Packaging fixture',2027,4,500);
select set_config('test.product_review_version',updated_at::text,true)
from public.enterprise_share_plans where id='ae300000-0000-4000-8000-000000000002';
select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000003","role":"authenticated"}',true);
set local role authenticated;
select is(public.admin_request_service_share_supplement_v2(
 'ae300000-0000-4000-8000-000000000002','ae400000-0000-4000-8000-000000000002',
 current_setting('test.product_review_version')::timestamptz,'Confirm packaging'),
 'ae400000-0000-4000-8000-000000000002'::uuid,'administrator can request a product supplement');
select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is((public.partner_service_share_workspace_v2()->'plans'->0->>'resource_type'),
 'product','workspace prioritizes the product needing information');
select throws_ok($q$select public.partner_resubmit_product_share_v2(
 'ae300000-0000-4000-8000-000000000002','ae400000-0000-4000-8000-000000000002',
 'ae500000-0000-4000-8000-000000000002','Paper packaging','{}','QC-2027-01')$q$,
 'P0001','enterprise_editor_required','viewer cannot update a product supplement');
select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select throws_ok($q$select public.partner_resubmit_service_share_with_photos_v2(
 'ae300000-0000-4000-8000-000000000002','ae400000-0000-4000-8000-000000000001',
 'ae500000-0000-4000-8000-000000000002','Paper packaging','{}')$q$,
 'P0001','service_share_plan_changed','request from a different plan cannot be reused');
select throws_ok($q$select public.partner_resubmit_service_share_with_photos_v2(
 'ae300000-0000-4000-8000-000000000002','ae400000-0000-4000-8000-000000000002',
 'ae500000-0000-4000-8000-000000000002','Paper packaging',
 array['ae100000-0000-4000-8000-000000000001/ae700000-0000-4000-8000-000000000001.jpg'])$q$,
 'P0001','invalid_service_share_photos','another plan photo cannot be reused');
select throws_ok($q$select public.partner_resubmit_product_share_v2(
 'ae300000-0000-4000-8000-000000000002','ae400000-0000-4000-8000-000000000002',
 'ae500000-0000-4000-8000-000000000002','Paper packaging','{}',repeat('x',2001))$q$,
 'P0001','invalid_product_share_evidence','oversized evidence is rejected before resubmission');
select is(public.partner_resubmit_product_share_v2(
 'ae300000-0000-4000-8000-000000000002','ae400000-0000-4000-8000-000000000002',
 'ae500000-0000-4000-8000-000000000002','Paper packaging','{}','  QC-2027-01  '),
 'ae500000-0000-4000-8000-000000000002'::uuid,'editor resubmits original product plan with evidence');
select is(public.partner_resubmit_product_share_v2(
 'ae300000-0000-4000-8000-000000000002','ae400000-0000-4000-8000-000000000002',
 'ae500000-0000-4000-8000-000000000002','Paper packaging','{}','QC-2027-01'),
 'ae500000-0000-4000-8000-000000000002'::uuid,'identical product evidence can retry');
select throws_ok($q$select public.partner_resubmit_product_share_v2(
 'ae300000-0000-4000-8000-000000000002','ae400000-0000-4000-8000-000000000002',
 'ae500000-0000-4000-8000-000000000002','Paper packaging','{}','Changed evidence')$q$,
 'P0001','product_share_evidence_mismatch','retry cannot alter product evidence');
select throws_ok('select public.admin_service_share_plan_queue_v2()',
 'P0001','admin_required','enterprise editor cannot use administrator evidence queue');
select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select is((select item->>'product_evidence' from jsonb_array_elements(public.admin_service_share_plan_queue_v2()->'plans') item
 where item->>'id'='ae300000-0000-4000-8000-000000000002'),'QC-2027-01','reviewer sees normalized product evidence');
reset role;
select is((select product_evidence from private.service_share_supplement_history_v2
 where id='ae500000-0000-4000-8000-000000000002'),'QC-2027-01','evidence remains in supplement history');
select ok(exists(select 1 from public.enterprise_share_plans
 where id='ae300000-0000-4000-8000-000000000002' and status='proposed' and supplement_text='Paper packaging'
   and reference_value_twd=500 and approved_points is null),'resubmission preserves reference value and requires manual review');
create function pg_temp.renew_product(
  p_source uuid default 'ae300000-0000-4000-8000-000000000002',
  p_operation uuid default 'ae300000-0000-4000-8000-000000000004',
  p_year integer default 2028, p_quarter integer default 1, p_quantity integer default 7,
  p_reference numeric default 600, p_reference_evidence text default 'New quote',
  p_evidence text default 'New QC'
) returns uuid language sql as $$
  select public.partner_renew_product_share_v2(p_source,p_operation,p_year,p_quarter,p_quantity,
    p_reference,p_reference_evidence,p_evidence);
$$;

insert into public.enterprise_share_plans(id,enterprise_id,resource_type,title,period_year,committed_quantity,status,approved_points)
values ('ae300000-0000-4000-8000-000000000003','ae200000-0000-4000-8000-000000000002',
  'product','Other company product',2027,1,'accepted',1);
select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select pg_temp.renew_product()','P0001','product_share_renewal_source_not_approved',
 'pending product cannot be renewed');
select throws_ok($q$select pg_temp.renew_product(p_source=>'ae300000-0000-4000-8000-000000000003')$q$,
 'P0001','enterprise_editor_required','cross-enterprise renewal denied');
reset role;
update public.enterprise_share_plans set status='accepted',approved_points=40
 where id='ae300000-0000-4000-8000-000000000002';
insert into public.enterprise_share_receipts(plan_id,quantity,kind)
values ('ae300000-0000-4000-8000-000000000002',3,'physical_stock');

select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok('select pg_temp.renew_product()','P0001','enterprise_editor_required','viewer cannot renew approved product');
select set_config('request.jwt.claims','{"sub":"ae100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select throws_ok('select pg_temp.renew_product(p_year=>2027,p_quarter=>4)','P0001',
 'product_share_renewal_period_not_later','cannot renew within source annual period');
select throws_ok('select pg_temp.renew_product(p_reference=>null)','P0001',
 'invalid_product_share_renewal','reference value and evidence must be paired');
select is(pg_temp.renew_product(),'ae300000-0000-4000-8000-000000000004'::uuid,'editor proposes following quarter');
select is(pg_temp.renew_product(),'ae300000-0000-4000-8000-000000000004'::uuid,'retry returns original proposal');
select throws_ok($q$select pg_temp.renew_product(p_evidence=>'Changed')$q$,'P0001',
 'product_share_renewal_request_mismatch','retry cannot modify evidence');
select throws_ok($q$select pg_temp.renew_product(p_operation=>'ae300000-0000-4000-8000-000000000005')$q$,
 'P0001','product_share_renewal_already_submitted','another operation cannot duplicate the period');
select is(pg_temp.renew_product(p_operation=>'ae300000-0000-4000-8000-000000000005',p_year=>2029,p_quarter=>null,
 p_reference=>null,p_reference_evidence=>'',p_evidence=>''),
 'ae300000-0000-4000-8000-000000000005'::uuid,'editor can submit a later annual commitment without valuation');
reset role;
select ok(exists(select 1 from public.enterprise_share_plans
 where id='ae300000-0000-4000-8000-000000000005' and period_quarter is null
   and reference_value_twd is null and reference_value_evidence is null and product_evidence is null),
 'annual renewal never copies old valuation or evidence implicitly');
select ok(exists(select 1 from public.enterprise_share_plans
 where id='ae300000-0000-4000-8000-000000000004' and renewed_from_plan_id='ae300000-0000-4000-8000-000000000002'
   and title='Product fixture' and status='proposed' and committed_quantity=7 and approved_points is null
   and reference_value_twd=600 and reference_value_evidence='New quote' and product_evidence='New QC'),
 'new commitment retains product description, new evidence and no approval');
select ok(exists(select 1 from public.enterprise_share_plans
 where id='ae300000-0000-4000-8000-000000000002' and status='accepted' and committed_quantity=4
   and approved_points=40 and reference_value_twd=500 and product_evidence='QC-2027-01'),
 'previous quantity, points and evidence are preserved');
select is((select array_agg(plan_id order by plan_id) from public.enterprise_share_receipts
 where plan_id in ('ae300000-0000-4000-8000-000000000002','ae300000-0000-4000-8000-000000000004')),
 array['ae300000-0000-4000-8000-000000000002'::uuid],'inbound stock remains with the source commitment');

select * from finish();
rollback;
