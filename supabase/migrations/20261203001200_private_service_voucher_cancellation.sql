alter table private.enterprise_service_issuances_v2 add column cancelled_at timestamptz;

create unique index enterprise_service_refund_once_v2
 on public.point_transactions(source_type,source_id) where source_type='enterprise_service_refund_v2';

create function private.cancel_enterprise_service_issuance_v2(p_issuance uuid)
returns void language plpgsql security invoker set search_path=''
as $$
declare
 v_actor uuid := auth.uid();
 v_issuance private.enterprise_service_issuances_v2%rowtype;
 v_voucher uuid;
 v_status text;
begin
 if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;

 select * into v_issuance from private.enterprise_service_issuances_v2 where id=p_issuance;
 if not found then raise exception 'service_issuance_unavailable'; end if;
 perform 1 from public.profiles where id=v_issuance.user_id for no key update;
 select * into strict v_issuance from private.enterprise_service_issuances_v2 where id=p_issuance for update;
 if v_issuance.cancelled_at is not null then return; end if;

 -- Both cancellation and redemption lock the voucher before the assignment.
 select v.id,v.status::text into v_voucher,v_status
 from public.enterprise_service_assignments_v2 a
 join public.enterprise_service_vouchers v on v.id=a.voucher_id
 where a.issuance_id=p_issuance and a.released_at is null for update of v;
 if not found or v_status<>'issued' then raise exception 'service_voucher_not_cancellable'; end if;

 if not exists(select 1 from public.point_transactions
   where source_type='enterprise_service_spend_v2' and source_id=p_issuance
     and user_id=v_issuance.user_id and tx_type='spend' and points=-v_issuance.points
     and expires_at=v_issuance.points_expires_at)
 then raise exception 'service_spend_mismatch'; end if;

 update public.enterprise_service_vouchers set status='cancelled' where id=v_voucher;
 update public.enterprise_service_assignments_v2 set released_at=clock_timestamp() where issuance_id=p_issuance;
 insert into public.point_transactions(user_id,tx_type,points,source_type,source_id,description,created_by,expires_at)
 values(v_issuance.user_id,'adjust',v_issuance.points,'enterprise_service_refund_v2',
   p_issuance,'取消企業服務券兌換，退回原效期共享點',v_actor,v_issuance.points_expires_at);
 update private.enterprise_service_issuances_v2 set cancelled_at=clock_timestamp() where id=p_issuance;
 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
 values(v_actor,'admin','enterprise_service_cancelled_v2','enterprise_service_issuance',p_issuance::text);
end;
$$;
revoke all on function private.cancel_enterprise_service_issuance_v2(uuid)
 from public,anon,authenticated,service_role;
