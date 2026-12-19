create function public.admin_group_buy_refund_preview_history_v4(p_offset integer,p_status text,p_lookup text,p_from date,p_through date)
returns table(refund_id uuid,order_id uuid,title text,product_amount numeric,shipping_amount numeric,
  reason text,status text,reviewed_at timestamptz,review_note text,reference text)
language plpgsql stable security definer set search_path=''
as $$
declare
  v_lookup text:=nullif(btrim(p_lookup),'');
  v_id uuid;
begin
  perform private.require_group_buy_refund_staff_v2();
  if p_offset is null or p_offset<0 then raise exception 'group_buy_refund_invalid_page'; end if;

  if p_status is null or p_status not in ('all','paid','rejected') then
    raise exception 'group_buy_refund_history_invalid_status';
  end if;
  if (p_from is not null and not isfinite(p_from))
    or (p_through is not null and not isfinite(p_through)) or p_from>p_through then
    raise exception 'group_buy_refund_history_invalid_dates';
  end if;
  if v_lookup is not null then
    if v_lookup !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      raise exception 'group_buy_refund_history_invalid_lookup';
    end if;
    v_id:=v_lookup::uuid;
  end if;

  return query
  select r.id,o.id,p.title::text,r.product_amount,r.shipping_amount,r.reason,r.status,
    r.reviewed_at,r.review_note,r.refund_bank_reference
  from private.group_buy_formal_refund_preview_v2 g
  join public.group_buy_v2_refunds r on r.id=g.refund_id
  join public.group_buy_v2_orders o on o.id=r.order_id
  join public.group_buy_proposals_v2 p on p.id=o.proposal_id
  where not o.is_preview and r.dispute_id is not null and r.status in ('paid','rejected')
    and (p_status='all' or r.status=p_status)
    and (v_id is null or r.id=v_id or o.id=v_id)
    and (p_from is null or r.reviewed_at >= (p_from::timestamp at time zone 'Asia/Taipei'))
    and (p_through is null or r.reviewed_at < ((p_through::timestamp + interval '1 day') at time zone 'Asia/Taipei'))
  order by r.reviewed_at desc,r.id desc offset p_offset limit 26;
end;
$$;
revoke all on function public.admin_group_buy_refund_preview_history_v4(integer,text,text,date,date) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_refund_preview_history_v4(integer,text,text,date,date) to authenticated;
