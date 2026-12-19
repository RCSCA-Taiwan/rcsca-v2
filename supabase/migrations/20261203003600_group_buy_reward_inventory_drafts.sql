create table private.group_buy_reward_inventory_v2 (
 contribution_id uuid primary key references public.group_buy_v2_reward_contributions(id),
 reward_id uuid not null unique references public.reward_catalog(id),
 quantity integer not null check(quantity=1),
 received_batch text not null check(length(received_batch) between 1 and 80),
 expires_on date,
 recorded_by uuid not null references auth.users(id),
 recorded_at timestamptz not null default clock_timestamp()
);
alter table private.group_buy_reward_inventory_v2 enable row level security;
revoke all on private.group_buy_reward_inventory_v2 from public,anon,authenticated,service_role;

create function private.guard_group_buy_reward_draft_v2()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
 if exists(select 1 from private.group_buy_reward_inventory_v2 where reward_id=old.id)
   and (new.status<>'draft' or new.fulfillment_type<>'delivery' or new.enterprise_id is not null
     or new.point_cost is distinct from old.point_cost)
 then raise exception 'group_buy_reward_catalog_locked'; end if;
 return new;
end;
$$;
revoke all on function private.guard_group_buy_reward_draft_v2() from public,anon,authenticated,service_role;
create trigger guard_group_buy_reward_draft_v2
 before update of status,fulfillment_type,enterprise_id,point_cost on public.reward_catalog
 for each row execute function private.guard_group_buy_reward_draft_v2();

create function public.admin_group_buy_reward_inventory_v2(p_proposal uuid)
returns table(contribution_id uuid,title text,description text,reward_id uuid,points integer,batch text,expires_on date)
language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
 return query
 select g.id,g.item_title,g.item_description,i.reward_id,c.point_cost,i.received_batch,i.expires_on
 from public.group_buy_v2_reward_contributions g
 join public.group_buy_proposals_v2 p on p.id=g.proposal_id
 left join private.group_buy_reward_inventory_v2 i on i.contribution_id=g.id
 left join public.reward_catalog c on c.id=i.reward_id
 where p.id=p_proposal and p.proposer_category='individual_member' and p.enterprise_id is null
   and p.status in ('approved','scheduled') and g.review_status='verified'
   and g.quantity=1 and g.verified_quantity=1 and g.received_quantity=1
   and g.verified_by is not null and g.verified_at is not null
 order by g.created_at,g.id;
end;
$$;

create function public.admin_stage_group_buy_reward_v2(p_contribution uuid,p_points integer,p_batch text,p_expires date)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_batch text:=btrim(coalesce(p_batch,''));
 v_gift public.group_buy_v2_reward_contributions%rowtype;
 v_existing private.group_buy_reward_inventory_v2%rowtype;
 v_reward uuid;
 v_cost integer;
begin
 if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
 if p_points is null or p_points<1 or length(v_batch) not between 1 and 80
   or (p_expires is not null and not isfinite(p_expires))
 then raise exception 'invalid_group_buy_reward_inventory'; end if;
 -- Approval/verification lock proposals before contributions.
 perform 1 from public.group_buy_proposals_v2 p
 join public.group_buy_v2_reward_contributions g on g.proposal_id=p.id
 where g.id=p_contribution and p.proposer_category='individual_member' and p.enterprise_id is null
   and p.status in ('approved','scheduled') for update of p;
 if not found then raise exception 'group_buy_reward_not_verified'; end if;
 select * into strict v_gift from public.group_buy_v2_reward_contributions where id=p_contribution for update;
 if v_gift.review_status<>'verified' or v_gift.quantity<>1 or v_gift.verified_quantity<>1
   or v_gift.received_quantity<>1 or v_gift.verified_by is null or v_gift.verified_at is null
 then raise exception 'group_buy_reward_not_verified'; end if;

 select * into v_existing from private.group_buy_reward_inventory_v2 where contribution_id=p_contribution;
 if found then
   select point_cost into strict v_cost from public.reward_catalog where id=v_existing.reward_id;
   if (v_cost,v_existing.received_batch,v_existing.expires_on) is distinct from (p_points,v_batch,p_expires)
   then raise exception 'group_buy_reward_inventory_mismatch'; end if;
   return v_existing.reward_id;
 end if;
 if p_expires<(now() at time zone 'Asia/Taipei')::date then raise exception 'invalid_group_buy_reward_inventory'; end if;
 insert into public.reward_catalog(title,description,category,point_cost,status,fulfillment_type)
 values(v_gift.item_title,v_gift.item_description,'daily',p_points,'draft','delivery')
 returning id into v_reward;
 insert into private.group_buy_reward_inventory_v2
   (contribution_id,reward_id,quantity,received_batch,expires_on,recorded_by)
 values(p_contribution,v_reward,1,v_batch,p_expires,v_actor);
 insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
 values(v_actor,'admin','group_buy_reward_staged','group_buy_reward_contribution',p_contribution::text);
 return v_reward;
end;
$$;
revoke all on function public.admin_group_buy_reward_inventory_v2(uuid),
 public.admin_stage_group_buy_reward_v2(uuid,integer,text,date) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_reward_inventory_v2(uuid),
 public.admin_stage_group_buy_reward_v2(uuid,integer,text,date) to authenticated;
