alter table public.group_buy_proposals_v2 add column application_review_note text;

create function private.assert_group_buy_applicant_v2(p public.group_buy_proposals_v2)
returns void language plpgsql security invoker set search_path=''
as $$
begin
 if not exists(select 1 from public.profiles where id=p.proposer_user_id and is_active)
 then raise exception 'group_buy_applicant_ineligible'; end if;
 if p.proposer_category='individual_member' and p.enterprise_id is null and p.required_reward_item_quantity=2 then
   if (private.member_points_wallet(p.proposer_user_id)->>'status') is distinct from 'active_cycle'
   then raise exception 'group_buy_applicant_ineligible'; end if;
 elsif p.proposer_category='enterprise_shop' and p.enterprise_id is not null and p.required_reward_item_quantity=0 then
   if not exists(select 1 from public.enterprises e join public.enterprise_users u on u.enterprise_id=e.id
    where e.id=p.enterprise_id and e.status='approved' and u.user_id=p.proposer_user_id and u.role in ('admin','editor'))
   then raise exception 'group_buy_applicant_ineligible'; end if;
 else
   raise exception 'group_buy_applicant_ineligible';
 end if;
end;
$$;
revoke all on function private.assert_group_buy_applicant_v2(public.group_buy_proposals_v2) from public,anon,authenticated,service_role;

create function public.admin_group_buy_application_queue_v2()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
 return coalesce((
   select jsonb_agg(to_jsonb(entry) order by (entry.status in ('submitted','approved')) desc,entry.created_at desc,entry.id) from (
     select p.id,p.title,coalesce(e.display_name,e.legal_name) as enterprise_name,owner.display_name as applicant_name,p.description,p.item_type,p.retail_price,p.group_price,p.quantity_limit,
       p.retail_evidence,p.fulfillment_terms,p.return_terms,p.status,p.proposer_category,
       p.application_review_note,p.fee_base_snapshot,p.fee_per_order_snapshot,p.scheduled_week,p.weekly_slot,p.created_at,
       coalesce((select jsonb_agg(jsonb_build_object('id',g.id,'title',g.item_title,'description',g.item_description,
         'verified',g.review_status='verified') order by g.created_at,g.id)
         from public.group_buy_v2_reward_contributions g where g.proposal_id=p.id),'[]'::jsonb) as gifts
     from public.group_buy_proposals_v2 p
     join private.group_buy_application_requests_v2 a on a.proposal_id=p.id
     left join public.enterprises e on e.id=p.enterprise_id
     left join public.profiles owner on owner.id=p.proposer_user_id
     where p.status in ('submitted','approved','rejected','scheduled')
     order by (p.status in ('submitted','approved')) desc,p.created_at desc,p.id limit 100
   ) entry
 ),'[]'::jsonb);
end;
$$;

create function public.admin_group_buy_application_action_v2(
 p_proposal uuid,p_action text,p_note text default null,p_gift uuid default null,p_week date default null
)
returns void language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_proposal public.group_buy_proposals_v2%rowtype;
 v_note text:=nullif(btrim(p_note),'');
 v_policy integer;
 v_slot smallint;
begin
 if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
 if p_action is null or p_action not in ('approve','reject','verify_gift','schedule')
    or length(v_note)>1000 or (p_action='reject' and v_note is null)
    or (p_action='verify_gift') is distinct from (p_gift is not null)
    or (p_action='schedule') is distinct from (p_week is not null)
 then raise exception 'invalid_group_buy_review'; end if;
 if p_action='schedule' then
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('group-buy-week:'||p_week::text,0));
 end if;
 select p.* into v_proposal from public.group_buy_proposals_v2 p
 join private.group_buy_application_requests_v2 a on a.proposal_id=p.id
 where p.id=p_proposal for update of p;
 if not found then raise exception 'group_buy_application_unavailable'; end if;

 case p_action
 when 'approve' then
   if v_proposal.status='approved' and v_proposal.application_review_note is not distinct from v_note then return; end if;
   if v_proposal.status<>'submitted' then raise exception 'group_buy_review_state_changed'; end if;
   perform private.assert_group_buy_applicant_v2(v_proposal);
   if v_proposal.proposer_category='enterprise_shop' then
     select id into v_policy from public.group_buy_v2_fee_policies
     where effective_from<=now() and base_fee=2000 and per_order_fee=20
     order by effective_from desc limit 1;
     if not found then raise exception 'group_buy_fee_policy_unavailable'; end if;
   end if;
   update public.group_buy_proposals_v2 set status='approved',application_review_note=v_note,
     fee_policy_id=v_policy,fee_base_snapshot=case when v_policy is null then 1000 else 2000 end,
     fee_per_order_snapshot=case when v_policy is null then 0 else 20 end,updated_at=clock_timestamp()
     where id=p_proposal;
 when 'reject' then
   if v_proposal.status='rejected' and v_proposal.application_review_note is not distinct from v_note then return; end if;
   if v_proposal.status<>'submitted' then raise exception 'group_buy_review_state_changed'; end if;
   update public.group_buy_proposals_v2 set status='rejected',application_review_note=v_note,
     updated_at=clock_timestamp() where id=p_proposal;
 when 'verify_gift' then
   if v_proposal.status not in ('submitted','approved') or v_proposal.proposer_category is distinct from 'individual_member'
   then raise exception 'group_buy_review_state_changed'; end if;
   update public.group_buy_v2_reward_contributions set received_quantity=1,verified_quantity=1,
       review_status='verified',verified_by=v_actor,verified_at=clock_timestamp()
     where id=p_gift and proposal_id=p_proposal and quantity=1 and review_status in ('proposed','received');
   if not found then
     if exists(select 1 from public.group_buy_v2_reward_contributions
       where id=p_gift and proposal_id=p_proposal and review_status='verified') then return; end if;
     raise exception 'group_buy_gift_unavailable';
   end if;
 when 'schedule' then
   if v_proposal.status='scheduled' and v_proposal.scheduled_week=p_week then return; end if;
   if v_proposal.status<>'approved' then raise exception 'group_buy_review_state_changed'; end if;
   if p_week<(date_trunc('week',now() at time zone 'Asia/Taipei'))::date then raise exception 'invalid_group_buy_review'; end if;
   perform private.assert_group_buy_applicant_v2(v_proposal);
   v_slot:=public.group_buy_v2_schedule(p_proposal,p_week);
 end case;

 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id,note)
 values(v_actor,'admin','group_buy_application_'||p_action,'group_buy_proposal',p_proposal::text,
   case p_action when 'verify_gift' then p_gift::text when 'schedule' then p_week::text||' #'||v_slot::text else v_note end);
end;
$$;

revoke all on function public.admin_group_buy_application_queue_v2(),
 public.admin_group_buy_application_action_v2(uuid,text,text,uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_application_queue_v2(),
 public.admin_group_buy_application_action_v2(uuid,text,text,uuid,date) to authenticated;

create function public.my_group_buy_application_reviews_v2()
returns table(id uuid,title text,status text,application_review_note text,scheduled_week date)
language sql stable security definer set search_path=''
as $$
 select a.id,a.title,a.status,p.application_review_note,p.scheduled_week
 from public.my_group_buy_applications_v2() a
 join public.group_buy_proposals_v2 p on p.id=a.id and p.proposer_user_id=auth.uid()
 order by a.created_at desc,a.id
$$;
revoke all on function public.my_group_buy_application_reviews_v2() from public,anon,authenticated,service_role;
grant execute on function public.my_group_buy_application_reviews_v2() to authenticated;
