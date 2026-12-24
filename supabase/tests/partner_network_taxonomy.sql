begin;
select set_config('rcsca.tax_owner',gen_random_uuid()::text,true),set_config('rcsca.tax_reviewer',gen_random_uuid()::text,true),set_config('rcsca.tax_request',gen_random_uuid()::text,true);
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
select current_setting(setting)::uuid,current_setting(setting)||'@example.invalid',now(),'{}'::jsonb from unnest(array['rcsca.tax_owner','rcsca.tax_reviewer']) setting;
insert into public.admin_roles(user_id,role_key) values(current_setting('rcsca.tax_reviewer')::uuid,'enterprise_reviewer');
select set_config('rcsca.tax_details',jsonb_build_object('industry_code','events.planning','professional_codes',jsonb_build_array('design.video'),'network_public_consent',true,'network_public_description','Synthetic public professional introduction','company_name','Synthetic categorized partner','tax_id','23456789','industry','ignored client label','region','臺北市','address','Private address must not be published','website_url','https://example.invalid','contact_name','Private contact','contact_title','Manager','contact_email','private@example.invalid','contact_phone','02-20000000','phone_extension','','mobile','0900000000','contribution_kind','both','contribution_description','Private pricing and scheduling conditions','direction','consult')::text,true);
insert into storage.objects(bucket_id,name)
values
 ('service-share-photos',current_setting('rcsca.tax_owner')||'/registration/11111111-1111-4111-8111-111111111111.jpg'),
 ('service-share-photos',current_setting('rcsca.tax_owner')||'/registration-product/22222222-2222-4222-8222-222222222222.jpg');
select set_config('rcsca.product_photo',current_setting('rcsca.tax_owner')||'/registration-product/22222222-2222-4222-8222-222222222222.jpg',true);
select set_config('request.jwt.claims',json_build_object('sub',current_setting('rcsca.tax_owner'),'role','authenticated')::text,true);
set local role authenticated;
do $$declare d jsonb:=current_setting('rcsca.tax_details')::jsonb;key uuid:=current_setting('rcsca.tax_request')::uuid;begin
 begin perform public.submit_enterprise_registration(d||'{"industry_code":"unknown"}',key);raise exception 'unknown_category_accepted';exception when raise_exception then if sqlerrm<>'invalid_industry_category' then raise;end if;end;
 begin perform public.submit_enterprise_registration(d||'{"professional_codes":["unknown"]}',key);raise exception 'unknown_specialty_accepted';exception when raise_exception then if sqlerrm<>'invalid_professional_categories' then raise;end if;end;
 begin perform public.submit_enterprise_registration(d||'{"network_public_description":""}',key);raise exception 'missing_public_description_accepted';exception when raise_exception then if sqlerrm<>'public_description_required' then raise;end if;end;
 begin perform public.submit_enterprise_registration(d||'{"service_commitment":{"title":"Invalid","description":"Text","year":2027,"quantity":0}}',key);raise exception 'invalid_commitment_accepted';exception when raise_exception then if sqlerrm<>'invalid_service_commitment' then raise;end if;end;
 d:=d||'{"service_commitment":{"title":"Synthetic registered service","description":"Service conditions","year":2027,"quarter":2,"quantity":5}}';
 d:=d||'{"product_commitment":{"title":"Synthetic registered product","description":"Product specifications","year":2027,"quarter":2,"quantity":9}}';
 d:=jsonb_set(d,'{service_commitment,photos}',jsonb_build_array(current_setting('rcsca.tax_owner')||'/registration/11111111-1111-4111-8111-111111111111.jpg'));
 begin
   perform public.submit_enterprise_registration(jsonb_set(d,'{product_commitment,photos}',jsonb_build_array(
    current_setting('rcsca.tax_reviewer')||'/registration-product/22222222-2222-4222-8222-222222222222.jpg')),key);
   raise exception 'foreign_photo_accepted';
 exception when raise_exception then if sqlerrm<>'invalid_product_share_photos' then raise;end if;end;
 d:=jsonb_set(d,'{product_commitment,photos}',jsonb_build_array(current_setting('rcsca.product_photo')));
 begin
   perform public.submit_enterprise_registration(jsonb_set(d,'{product_commitment,reference_value_twd}','251'),key);
   raise exception 'missing_product_evidence_accepted';
 exception when raise_exception then if sqlerrm<>'invalid_product_reference_value' then raise;end if;end;
 d:=jsonb_set(d,'{product_commitment,reference_value_evidence}','"  Synthetic retailer quote  "');
 begin
   perform public.submit_enterprise_registration(jsonb_set(d,'{product_commitment,reference_value_twd}','251.5'),key);
   raise exception 'fractional_product_price_accepted';
 exception when raise_exception then if sqlerrm<>'invalid_product_reference_value' then raise;end if;end;
 d:=jsonb_set(d,'{product_commitment,reference_value_twd}','251');
 perform set_config('rcsca.tax_app',public.submit_enterprise_registration(d,key)::text,true);
 if (select product_commitment->'photos' from public.enterprise_applications where id=current_setting('rcsca.tax_app')::uuid)
    is distinct from jsonb_build_array(current_setting('rcsca.product_photo'))
 then raise exception 'product_photo_not_persisted';end if;
 if public.submit_enterprise_registration(d,key)::text<>current_setting('rcsca.tax_app') then raise exception 'request_duplicated';end if;
 begin perform public.submit_enterprise_registration(d||'{"professional_codes":["events.photo"]}',key);raise exception 'changed_mapping_on_retry';exception when raise_exception then if sqlerrm<>'request_conflict' then raise;end if;end;
 if (select industry from public.enterprise_applications where id=current_setting('rcsca.tax_app')::uuid)<>'活動、公關與展演／活動企劃執行' then raise exception 'client_label_trusted';end if;
 begin perform public.network_submit_categorized_profile('unknown','Synthetic category node','Test','','Test');raise exception 'unknown_network_category_accepted';exception when raise_exception then if sqlerrm<>'invalid_industry_category' then raise;end if;end;
 perform public.network_submit_categorized_profile('legal.law','Synthetic category node','Test','','Test');
end$$;
reset role;
do $$begin
 if exists(select 1 from public.enterprise_share_plans where registration_application_id=current_setting('rcsca.tax_app')::uuid) then raise exception 'pending_registration_created_plan';end if;
end$$;
set local role anon;
do $$begin if exists(select 1 from public.public_network_directory where display_name in ('Synthetic categorized partner','Synthetic category node')) then raise exception 'pending_registration_published';end if;end$$;
reset role;
select set_config('request.jwt.claims',json_build_object('sub',gen_random_uuid(),'role','authenticated')::text,true);
set local role authenticated;
do $$begin
 if exists(select 1 from storage.objects where bucket_id='service-share-photos' and name=current_setting('rcsca.product_photo'))
 then raise exception 'unrelated_account_read_registration_product_photo';end if;
end$$;
reset role;
select set_config('request.jwt.claims',json_build_object('sub',current_setting('rcsca.tax_reviewer'),'role','authenticated')::text,true);
set local role authenticated;
do $$begin
 if not exists(select 1 from storage.objects where bucket_id='service-share-photos' and name=current_setting('rcsca.product_photo'))
 then raise exception 'reviewer_cannot_read_pending_product_photo';end if;
end$$;
select set_config('rcsca.tax_enterprise',public.admin_review_enterprise_application(current_setting('rcsca.tax_app')::uuid,'approved','Verified classification and consented public introduction')::text,true);
reset role;
do $$begin
 if (select count(*) from public.enterprise_share_plans where registration_application_id=current_setting('rcsca.tax_app')::uuid
   and enterprise_id=current_setting('rcsca.tax_enterprise')::uuid and resource_type='service' and status='proposed'
   and title='Synthetic registered service' and period_year=2027 and period_quarter=2 and committed_quantity=5
   and approved_points is null)<>1 then raise exception 'registered_plan_not_staged_for_review';end if;
 if (select count(*) from public.enterprise_share_plan_images i join public.enterprise_share_plans p on p.id=i.plan_id
   where p.registration_application_id=current_setting('rcsca.tax_app')::uuid and p.resource_type='service' and i.display_order=1)<>1
 then raise exception 'approved_registration_photo_not_linked';end if;
 if not exists(select 1 from public.enterprise_share_plan_images i join public.enterprise_share_plans p on p.id=i.plan_id
   where p.registration_application_id=current_setting('rcsca.tax_app')::uuid and p.resource_type='product'
     and i.storage_path=current_setting('rcsca.product_photo') and i.display_order=1)
 then raise exception 'approved_registration_product_photo_not_linked';end if;
 if (select count(*) from public.enterprise_share_plans where registration_application_id=current_setting('rcsca.tax_app')::uuid
   and enterprise_id=current_setting('rcsca.tax_enterprise')::uuid and resource_type='product' and status='proposed'
   and title='Synthetic registered product' and period_year=2027 and period_quarter=2 and committed_quantity=9
   and reference_value_twd=251 and reference_value_evidence='Synthetic retailer quote'
   and approved_points is null)<>1 then raise exception 'registered_product_not_staged_for_review';end if;
 if (select count(*) from public.enterprise_network_entries where enterprise_id=current_setting('rcsca.tax_enterprise')::uuid)<>2 then raise exception 'primary_specialty_mapping_missing';end if;
 if (select count(*) from public.network_categories)<>176 then raise exception 'taxonomy_catalog_count_changed';end if;
 if has_table_privilege('authenticated','public.enterprise_network_entries','INSERT') then raise exception 'direct_mapping_write_granted';end if;
end$$;
insert into public.admin_roles(user_id,role_key) values(current_setting('rcsca.tax_reviewer')::uuid,'admin');
insert into public.enterprise_share_points_policies(points_per_twd,rounding_increment,effective_from,approved_by)
values (2,10,now(),current_setting('rcsca.tax_reviewer')::uuid);
set local role authenticated;
do $$declare p jsonb; begin
 select item into p from jsonb_array_elements(public.admin_service_share_plan_queue_v2()->'plans') item
 where item->>'title'='Synthetic registered product' and item->>'resource_type'='product';
 if p is null then raise exception 'product_missing_from_review_queue'; end if;
 if (p->>'suggested_points')::integer is distinct from 510
   or p->>'reference_value_evidence' is distinct from 'Synthetic retailer quote'
   or p->>'policy_id' is null then raise exception 'registered_price_not_used_by_suggestion';end if;
 perform public.admin_review_service_share_plan_version_v2(
   (p->>'id')::uuid,gen_random_uuid(),'approved',25,'Synthetic manual adjustment after verifying value',
   (p->>'policy_id')::uuid,(p->>'suggested_points')::integer,(p->>'updated_at')::timestamptz
 );
end$$;
reset role;
do $$begin
 if not exists(select 1 from public.enterprise_share_plans where registration_application_id=current_setting('rcsca.tax_app')::uuid
   and resource_type='product' and status='accepted' and approved_points=25) then raise exception 'product_points_not_approved'; end if;
 if not exists (
   select 1 from public.enterprise_share_points_reviews r
   join public.enterprise_share_plans p on p.id=r.plan_id
   where p.registration_application_id=current_setting('rcsca.tax_app')::uuid and p.resource_type='product'
     and r.reference_value_twd=251 and r.suggested_points=510 and r.approved_points=25 and r.policy_id is not null
 ) then raise exception 'product_valuation_review_snapshot_missing';end if;
end$$;
set local role anon;
do $$begin
 if (select count(*) from public.public_network_directory where display_name='Synthetic categorized partner' and category in ('events.planning','design.video') and public_description='Synthetic public professional introduction')<>2 then raise exception 'approved_public_mapping_missing';end if;
 if exists(select 1 from public.public_network_directory where display_name='Synthetic categorized partner' and (public_description like '%Private%' or public_description like '%Synthetic retailer quote%')) then raise exception 'private_registration_detail_leaked';end if;
end$$;
reset role;
update public.enterprises set status='cancelled' where id=current_setting('rcsca.tax_enterprise')::uuid;
set local role anon;
do $$begin if exists(select 1 from public.public_network_directory where display_name='Synthetic categorized partner') then raise exception 'inactive_partner_still_public';end if;end$$;
reset role;
select 'PASS: shared 176-category catalog, strict category validation, primary and cross-industry mappings, retry conflicts, pending privacy, consented approval-to-network publication, no private contact leakage and inactive partner hiding' as result;
rollback;
