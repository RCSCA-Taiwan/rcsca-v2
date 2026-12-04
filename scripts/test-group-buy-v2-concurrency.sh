#!/usr/bin/env bash
set -euo pipefail
# Fixed loopback endpoint of disposable default Supabase stack; never accept remote URL.
export PGHOST=127.0.0.1 PGPORT=54322 PGUSER=postgres PGDATABASE=postgres PGPASSWORD=postgres
unset PGSERVICE PGSERVICEFILE PGOPTIONS
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
psql -X -v ON_ERROR_STOP=1 <<'SQL'
insert into auth.users(id) values ('f1000000-0000-4000-8000-000000000010'),('f1000000-0000-4000-8000-000000000011');
insert into public.group_buy_proposals_v2(id,proposer_user_id,title,retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,scheduled_week,weekly_slot,status)
values ('f2000000-0000-4000-8000-000000000010','f1000000-0000-4000-8000-000000000010','Concurrency fixture',100,80,50,'fixture','fixture','2099-01-05',1,'open');
SQL
reserve() {
 psql -X -v ON_ERROR_STOP=1 -c "select public.group_buy_v2_reserve('f2000000-0000-4000-8000-000000000010','f1000000-0000-4000-8000-0000000000$1','f3000000-0000-4000-8000-0000000000$1',30,0,now()+interval '1 hour');"
}
reserve 10 >"$tmp/a" 2>&1 & a=$!
reserve 11 >"$tmp/b" 2>&1 & b=$!
ra=0; rb=0
wait "$a" || ra=$?
wait "$b" || rb=$?
cat "$tmp/a" "$tmp/b"
if ! { [[ $ra == 0 && $rb != 0 ]] || [[ $rb == 0 && $ra != 0 ]]; }; then exit 1; fi
grep -q 'Insufficient stock' "$tmp/a" "$tmp/b"
result=$(psql -X -At -v ON_ERROR_STOP=1 -c "select count(*)||':'||sum(quantity) from public.group_buy_v2_orders where proposal_id='f2000000-0000-4000-8000-000000000010' and status='reserved'")
[[ "$result" == '1:30' ]]
echo 'Concurrent capacity regression passed'

# Exercise the authenticated preview checkout, including fulfillment and the preview stock scope.
psql -X -v ON_ERROR_STOP=1 <<'SQL'
insert into auth.users(id,email,raw_user_meta_data) values
 ('fb100000-0000-4000-8000-000000000001','concurrency-preview-a@example.invalid','{}'),
 ('fb100000-0000-4000-8000-000000000002','concurrency-preview-b@example.invalid','{}');
insert into public.memberships(user_id,membership_type,status)
select id,'annual','active' from auth.users where id in
 ('fb100000-0000-4000-8000-000000000001','fb100000-0000-4000-8000-000000000002');
insert into private.membership_register(user_id,membership_year,membership_type,full_name,member_since,confirmed_by)
select id,extract(year from now() at time zone 'Asia/Taipei')::int,'annual','Synthetic buyer',
 (now() at time zone 'Asia/Taipei')::date,id from auth.users where id in
 ('fb100000-0000-4000-8000-000000000001','fb100000-0000-4000-8000-000000000002');
insert into private.group_buy_checkout_preview_users_v2(user_id) values
 ('fb100000-0000-4000-8000-000000000001'),('fb100000-0000-4000-8000-000000000002');
insert into public.group_buy_proposals_v2(id,proposer_user_id,title,retail_price,group_price,
 quantity_limit,fulfillment_terms,return_terms,scheduled_week,weekly_slot,status)
values ('fb200000-0000-4000-8000-000000000001','fb100000-0000-4000-8000-000000000001',
 'Preview concurrency fixture',100,80,50,'Synthetic delivery','Synthetic return',
 (date_trunc('week',now() at time zone 'Asia/Taipei')::date+35),1,'scheduled');
insert into private.group_buy_checkout_preview_slots_v2 values ('fb200000-0000-4000-8000-000000000001');
insert into public.group_buy_v2_shipping_quotes(proposal_id,method,fee,units_per_box)
values ('fb200000-0000-4000-8000-000000000001','home',60,50);
insert into public.group_buy_v2_orders(proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,is_preview)
values ('fb200000-0000-4000-8000-000000000001','fb100000-0000-4000-8000-000000000001',
 'fb300000-0000-4000-8000-000000000001',49,80,60,now()+interval '1 hour',true);
SQL

# Start the second request after the first has reserved its unit, but before it commits.
export RCSCA_PREVIEW_READY="$tmp/preview-ready"
psql -X -v ON_ERROR_STOP=1 >"$tmp/preview-a" 2>&1 <<'SQL' &
begin;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"fb100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.member_confirm_group_buy_preview_checkout_v2('fb200000-0000-4000-8000-000000000001',
 'fb300000-0000-4000-8000-000000000002',1,60,
 '{"method":"home","name":"Synthetic A","phone":"0900000000","address":"Synthetic A"}'::jsonb,
 public.member_group_buy_preview_details_v2('fb200000-0000-4000-8000-000000000001')->>'terms_version');
reset role;
\! touch "$RCSCA_PREVIEW_READY"
do $$
declare deadline timestamptz:=clock_timestamp()+interval '12 seconds';
begin
 loop
  perform pg_stat_clear_snapshot();
  exit when exists(select 1 from pg_stat_activity where application_name='rcsca-preview-stock-second'
    and pg_backend_pid()=any(pg_blocking_pids(pid)));
  if clock_timestamp()>=deadline then raise exception 'Second checkout did not wait on the first connection'; end if;
  perform pg_sleep(0.05);
 end loop;
end $$;
commit;
SQL
pa=$!
for i in {1..120}; do
 [[ ! -f "$RCSCA_PREVIEW_READY" ]] || break
 kill -0 "$pa" 2>/dev/null || break
 sleep 0.05
done
if [[ ! -f "$RCSCA_PREVIEW_READY" ]]; then
 wait "$pa" || true
 cat "$tmp/preview-a"
 exit 1
fi
rb=0
PGAPPNAME=rcsca-preview-stock-second psql -X -v ON_ERROR_STOP=1 >"$tmp/preview-b" 2>&1 <<'SQL' || rb=$?
begin;
set local lock_timeout='15s';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"fb100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select public.member_confirm_group_buy_preview_checkout_v2('fb200000-0000-4000-8000-000000000001',
 'fb300000-0000-4000-8000-000000000003',1,60,
 '{"method":"home","name":"Synthetic B","phone":"0900000000","address":"Synthetic B"}'::jsonb,
 public.member_group_buy_preview_details_v2('fb200000-0000-4000-8000-000000000001')->>'terms_version');
commit;
SQL
ra=0
wait "$pa" || ra=$?
cat "$tmp/preview-a" "$tmp/preview-b"
[[ "$ra" == 0 && "$rb" != 0 ]]
grep -q 'Insufficient stock' "$tmp/preview-b"
result=$(psql -X -At -v ON_ERROR_STOP=1 <<'SQL'
select count(*)||':'||sum(o.quantity)||':'||count(f.order_id)||':'||count(*) filter (where not o.is_preview)
from public.group_buy_v2_orders o left join public.group_buy_v2_fulfillment f on f.order_id=o.id
where o.proposal_id='fb200000-0000-4000-8000-000000000001' and o.status='reserved';
SQL
)
[[ "$result" == '2:50:1:0' ]]
echo 'Concurrent preview checkout regression passed'

# Fixtures remain only in the disposable stack, removed by CI teardown.
