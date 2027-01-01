create function private.group_buy_filtered_payout_previews_v2(p_kind text,p_lookup text,p_from date,p_through date)
returns table(proposal_id uuid,snapshot_id uuid,title text,confirmed_at timestamptz,amount numeric,reference text,
  captured_at timestamptz,product_net numeric,shipping_balance numeric)
language plpgsql stable security invoker set search_path=''
as $$
declare
  v_lookup text:=nullif(btrim(p_lookup),'');
  v_snapshot uuid;
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;

  if p_kind is null or p_kind not in ('all','positive','zero') or char_length(v_lookup)>69
  then raise exception 'group_buy_payout_register_invalid_filter'; end if;
  if (p_from is not null and not isfinite(p_from)) or (p_through is not null and not isfinite(p_through))
    or p_from>p_through
  then raise exception 'group_buy_payout_register_invalid_dates'; end if;
  if v_lookup ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    v_snapshot:=v_lookup::uuid;
  end if;

  return query
  select c.proposal_id,c.snapshot_id,p.title::text,c.confirmed_at,c.amount,c.reference,
    s.captured_at,(s.review->>'estimated_product_net')::numeric,(s.review->>'shipping_balance')::numeric
  from private.group_buy_payout_confirmation_previews_v2 c
  join private.group_buy_settlement_approval_preview_campaigns_v2 g on g.proposal_id=c.proposal_id
  join public.group_buy_proposals_v2 p on p.id=c.proposal_id
  join private.group_buy_v2_formal_settlement_snapshots s on s.id=c.snapshot_id and s.proposal_id=c.proposal_id
  where (p_kind='all' or (p_kind='positive' and c.amount>0) or (p_kind='zero' and c.amount=0))
    and (v_lookup is null or c.reference=v_lookup or c.snapshot_id=v_snapshot)
    and (p_from is null or c.confirmed_at >= (p_from::timestamp at time zone 'Asia/Taipei'))
    and (p_through is null or c.confirmed_at < ((p_through::timestamp + interval '1 day') at time zone 'Asia/Taipei'));
end;
$$;
revoke all on function private.group_buy_filtered_payout_previews_v2(text,text,date,date)
  from public,anon,authenticated,service_role;

create or replace function public.admin_group_buy_payout_preview_register_v5(p_offset integer,p_kind text,p_lookup text,p_from date,p_through date)
returns table(proposal_id uuid,snapshot_id uuid,title text,confirmed_at timestamptz,amount numeric,reference text,
  captured_at timestamptz,product_net numeric,shipping_balance numeric)
language plpgsql stable security definer set search_path=''
as $$
begin
  if p_offset is null or p_offset<0 then raise exception 'group_buy_settlement_invalid_page'; end if;
  return query select r.* from private.group_buy_filtered_payout_previews_v2(p_kind,p_lookup,p_from,p_through) r
  order by r.confirmed_at desc,r.proposal_id desc offset p_offset limit 26;
end;
$$;

create function public.admin_group_buy_payout_preview_register_v6(p_offset integer,p_kind text,p_lookup text,p_from date,p_through date)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if p_offset is null or p_offset<0 then raise exception 'group_buy_settlement_invalid_page'; end if;
  return (
    with matching as (
      select * from private.group_buy_filtered_payout_previews_v2(p_kind,p_lookup,p_from,p_through)
    ), page as (
      select * from matching order by confirmed_at desc,proposal_id desc offset p_offset limit 26
    )
    select jsonb_build_object(
      'rows',coalesce((select jsonb_agg(to_jsonb(p) order by p.confirmed_at desc,p.proposal_id desc) from page p),'[]'::jsonb),
      'totals',(select jsonb_build_object(
        'count',count(*),'positive',count(*) filter (where amount>0),'zero',count(*) filter (where amount=0),
        'amount',coalesce(sum(amount),0)
      ) from matching)
    )
  );
end;
$$;
revoke all on function public.admin_group_buy_payout_preview_register_v6(integer,text,text,date,date)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_payout_preview_register_v6(integer,text,text,date,date) to authenticated;
