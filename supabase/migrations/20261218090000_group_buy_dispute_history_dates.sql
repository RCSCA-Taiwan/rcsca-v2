create function public.admin_group_buy_dispute_resolution_history_v4(p_offset integer,p_lookup text,p_from date,p_through date)
returns table(dispute_id uuid,order_id uuid,title text,reason text,resolution text,resolved_at timestamptz)
language plpgsql stable security definer set search_path=''
as $$
declare
  v_lookup text:=nullif(btrim(p_lookup),'');
  v_id uuid;
begin
  perform private.require_group_buy_dispute_staff_v2();
  if p_offset is null or p_offset<0 then raise exception 'group_buy_dispute_invalid_page'; end if;

  if (p_from is not null and not isfinite(p_from))
    or (p_through is not null and not isfinite(p_through)) or p_from>p_through then
    raise exception 'group_buy_dispute_history_invalid_dates';
  end if;
  if v_lookup is not null then
    if v_lookup !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      raise exception 'group_buy_dispute_history_invalid_lookup';
    end if;
    v_id:=v_lookup::uuid;
  end if;

  return query
  select d.id,o.id,p.title::text,d.reason,d.resolution,d.resolved_at
  from private.group_buy_formal_dispute_resolution_preview_v2 g
  join public.group_buy_v2_disputes d on d.id=g.dispute_id
  join public.group_buy_v2_orders o on o.id=d.order_id
  join public.group_buy_proposals_v2 p on p.id=o.proposal_id
  where d.status='resolved' and d.request_id is not null and not o.is_preview
    and (v_id is null or d.id=v_id or o.id=v_id)
    and (p_from is null or d.resolved_at >= (p_from::timestamp at time zone 'Asia/Taipei'))
    and (p_through is null or d.resolved_at < ((p_through::timestamp + interval '1 day') at time zone 'Asia/Taipei'))
  order by d.resolved_at desc,d.id desc offset p_offset limit 26;
end;
$$;
revoke all on function public.admin_group_buy_dispute_resolution_history_v4(integer,text,date,date) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_dispute_resolution_history_v4(integer,text,date,date) to authenticated;
