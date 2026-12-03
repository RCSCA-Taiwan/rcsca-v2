-- Read-only admin endpoints. Settlement approval and payout remain private.
create function public.admin_group_buy_formal_settlement_campaigns_v2(p_offset integer)
returns table(id uuid,title text,status text,scheduled_week date,weekly_slot integer)
language plpgsql stable security definer set search_path=''
as $$
begin
 if not coalesce(private.is_admin('admin'),false) or not exists(
  select 1 from public.group_buy_v2_staff_permissions where user_id=auth.uid() and permission='approve_settlement'
 ) then raise exception 'group_buy_settlement_staff_required'; end if;
 if p_offset is null or p_offset<0 then raise exception 'group_buy_settlement_invalid_page'; end if;
 return query
 select p.id,p.title::text,p.status::text,p.scheduled_week,p.weekly_slot::integer
 from public.group_buy_proposals_v2 p
 where p.status in ('open','closed')
 order by p.scheduled_week desc nulls last,p.weekly_slot,p.id
 limit 26 offset p_offset;
end;
$$;

create function public.admin_group_buy_formal_settlement_review_v2(p_proposal uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
 if not coalesce(private.is_admin('admin'),false)
 then raise exception 'group_buy_settlement_staff_required'; end if;
 return private.group_buy_formal_settlement_review_v2(p_proposal);
end;
$$;

revoke all on function public.admin_group_buy_formal_settlement_campaigns_v2(integer),
 public.admin_group_buy_formal_settlement_review_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_formal_settlement_campaigns_v2(integer),
 public.admin_group_buy_formal_settlement_review_v2(uuid) to authenticated;
