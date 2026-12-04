-- Record staff evidence of shipping reconciliation separately from seller payout.
create table private.group_buy_v2_shipping_reconciliations (
 id uuid primary key default gen_random_uuid(),
 proposal_id uuid not null references public.group_buy_proposals_v2(id),
 request_id uuid not null,
 gross_shipping_amount numeric(14,2) not null check(gross_shipping_amount>=0),
 refunded_shipping_amount numeric(14,2) not null check(refunded_shipping_amount between 0 and gross_shipping_amount),
 evidence text not null check(length(btrim(evidence)) between 1 and 2000),
 recorded_by uuid not null references auth.users(id),
 recorded_at timestamptz not null default clock_timestamp(),
 unique(proposal_id,request_id)
);
alter table private.group_buy_v2_shipping_reconciliations enable row level security;
revoke all on private.group_buy_v2_shipping_reconciliations from public,anon,authenticated,service_role;

create function private.group_buy_record_shipping_reconciliation_v2(
 p_proposal uuid,p_request uuid,p_received numeric,p_refunded numeric,p_evidence text
)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_evidence text:=btrim(coalesce(p_evidence,''));
 v_previous private.group_buy_v2_shipping_reconciliations%rowtype;
 v_check jsonb;
 v_id uuid;
begin
 if not coalesce(private.is_admin('admin'),false) or not exists(
  select 1 from public.group_buy_v2_staff_permissions where user_id=v_actor and permission='approve_settlement'
 ) then raise exception 'group_buy_settlement_staff_required'; end if;
 if p_request is null or p_received is null or p_refunded is null
   or p_received not between 0 and 999999999999.99 or p_refunded not between 0 and p_received
   or round(p_received,2)<>p_received or round(p_refunded,2)<>p_refunded
   or length(v_evidence) not between 1 and 2000
 then raise exception 'group_buy_shipping_evidence_required'; end if;

 perform 1 from public.group_buy_proposals_v2 where id=p_proposal for update;
 if not found then raise exception 'group_buy_formal_settlement_unavailable'; end if;
 select * into v_previous from private.group_buy_v2_shipping_reconciliations
 where proposal_id=p_proposal and request_id=p_request;
 if found then
  if (v_previous.recorded_by,v_previous.gross_shipping_amount,v_previous.refunded_shipping_amount,v_previous.evidence)
   is distinct from (v_actor,p_received,p_refunded,v_evidence)
  then raise exception 'group_buy_shipping_reconciliation_request_mismatch'; end if;
  return v_previous.id;
 end if;

 v_check:=private.group_buy_formal_settlement_review_v2(p_proposal);
 if v_check->>'status' not in ('estimated','negative')
 then raise exception 'group_buy_shipping_reconciliation_held'; end if;
 if p_received is distinct from (v_check->>'gross_shipping_receipts')::numeric
   or p_refunded is distinct from (v_check->>'refunded_shipping_amount')::numeric
 then raise exception 'group_buy_shipping_reconciliation_amount_mismatch'; end if;
 insert into private.group_buy_v2_shipping_reconciliations(
  proposal_id,request_id,gross_shipping_amount,refunded_shipping_amount,evidence,recorded_by
 ) values(p_proposal,p_request,p_received,p_refunded,v_evidence,v_actor)
 returning id into v_id;
 return v_id;
end;
$$;
revoke all on function private.group_buy_record_shipping_reconciliation_v2(uuid,uuid,numeric,numeric,text)
 from public,anon,authenticated,service_role;
