create table private.enterprise_service_issuances_v2 (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references public.profiles(id),
 request_id uuid not null,
 reward_id uuid not null references public.reward_catalog(id),
 points integer not null check(points>0),
 points_expires_at timestamptz not null,
 unique(user_id,request_id)
);
alter table private.enterprise_service_issuances_v2 enable row level security;
revoke all on private.enterprise_service_issuances_v2 from public,anon,authenticated,service_role;

alter table public.enterprise_service_assignments_v2
 alter column redemption_id drop not null,
 add column issuance_id uuid unique references private.enterprise_service_issuances_v2(id),
 add constraint enterprise_service_assignment_source_v2
 check ((redemption_id is null) <> (issuance_id is null));

create or replace function public.enterprise_service_assignment_guard_v2()
returns trigger language plpgsql security invoker set search_path=''
as $$
declare
 v_status text;
 v_reward uuid;
 v_catalog uuid;
begin
 if tg_op='UPDATE' then
   if new.voucher_id is distinct from old.voucher_id
     or new.redemption_id is distinct from old.redemption_id
     or new.issuance_id is distinct from old.issuance_id
     or new.assigned_at is distinct from old.assigned_at
     or old.released_at is not null or new.released_at is null
   then raise exception 'Assignment history immutable'; end if;
   return new;
 end if;
 select v.status::text,l.reward_id into v_status,v_catalog
 from public.enterprise_service_vouchers v
 join public.enterprise_service_catalog_v2 l on l.receipt_id=v.receipt_id
 where v.id=new.voucher_id for update of v;
 if not found or v_status<>'available' then raise exception 'Voucher unavailable'; end if;
 if new.issuance_id is null then
   select reward_id into strict v_reward from public.reward_redemptions where id=new.redemption_id;
 else
   select reward_id into strict v_reward from private.enterprise_service_issuances_v2 where id=new.issuance_id;
 end if;
 if v_reward is distinct from v_catalog then raise exception 'Voucher reward mismatch'; end if;
 if new.released_at is not null then raise exception 'Invalid initial assignment'; end if;
 return new;
end;
$$;

create function private.issue_enterprise_service_voucher_v2(p_user uuid,p_request uuid,p_reward uuid,p_quoted_points integer)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
 v_issuance private.enterprise_service_issuances_v2%rowtype;
 v_wallet jsonb;
 v_expires timestamptz;
 v_cost integer;
 v_voucher uuid;
begin
 if p_user is null or p_request is null or p_reward is null or coalesce(p_quoted_points,0)<1
 then raise exception 'invalid_service_issuance'; end if;
 perform 1 from public.profiles where id=p_user and is_active for no key update;
 if not found then raise exception 'active_member_required'; end if;

 select * into v_issuance from private.enterprise_service_issuances_v2
 where user_id=p_user and request_id=p_request;
 if found then
   if v_issuance.reward_id<>p_reward or v_issuance.points<>p_quoted_points
   then raise exception 'service_issuance_request_mismatch'; end if;
   return v_issuance.id;
 end if;

 v_wallet:=private.member_points_wallet(p_user);
 if (v_wallet->>'status') is distinct from 'active_cycle'
 then raise exception 'active_member_required'; end if;
 v_expires:=(v_wallet->>'expires_at')::timestamptz;
 if v_expires is null or v_expires<=now() then raise exception 'active_member_required'; end if;

 select point_cost into v_cost from public.reward_catalog where id=p_reward for update;
 if not found then raise exception 'service_voucher_unavailable'; end if;
 if v_cost is distinct from p_quoted_points then raise exception 'service_points_changed'; end if;
 if coalesce((v_wallet->>'balance')::bigint,0)<v_cost then raise exception 'insufficient_points'; end if;

 v_voucher:=private.lock_enterprise_service_voucher_v2(p_reward);
 if v_voucher is null then raise exception 'service_voucher_unavailable'; end if;

 insert into private.enterprise_service_issuances_v2(user_id,request_id,reward_id,points,points_expires_at)
 values(p_user,p_request,p_reward,v_cost,v_expires) returning * into v_issuance;
 insert into public.enterprise_service_assignments_v2(voucher_id,issuance_id)
 values(v_voucher,v_issuance.id);
 update public.enterprise_service_vouchers set status='reserved' where id=v_voucher;
 update public.enterprise_service_vouchers set status='issued' where id=v_voucher;
 insert into public.point_transactions(user_id,tx_type,points,source_type,source_id,description,created_by,expires_at)
 values(p_user,'spend',-v_cost,'enterprise_service_spend_v2',v_issuance.id,'企業服務券兌換扣除共享點',p_user,v_expires);
 return v_issuance.id;
end;
$$;
revoke all on function private.issue_enterprise_service_voucher_v2(uuid,uuid,uuid,integer)
 from public,anon,authenticated,service_role;
