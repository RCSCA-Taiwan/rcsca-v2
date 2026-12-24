create function public.admin_group_buy_dispute_resolution_history_v2(p_offset integer)
returns table(dispute_id uuid,order_id uuid,title text,reason text,resolution text,resolved_at timestamptz)
language plpgsql stable security definer set search_path=''
as $$
begin
  perform private.require_group_buy_dispute_staff_v2();
  if p_offset is null or p_offset<0 then raise exception 'group_buy_dispute_invalid_page'; end if;

  return query
  select d.id,o.id,p.title::text,d.reason,d.resolution,d.resolved_at
  from private.group_buy_formal_dispute_resolution_preview_v2 g
  join public.group_buy_v2_disputes d on d.id=g.dispute_id
  join public.group_buy_v2_orders o on o.id=d.order_id
  join public.group_buy_proposals_v2 p on p.id=o.proposal_id
  where d.status='resolved' and d.request_id is not null and not o.is_preview
  order by d.resolved_at desc,d.id desc offset p_offset limit 26;
end;
$$;
revoke all on function public.admin_group_buy_dispute_resolution_history_v2(integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_dispute_resolution_history_v2(integer) to authenticated;
