begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(11);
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
select * from finish();
rollback;
