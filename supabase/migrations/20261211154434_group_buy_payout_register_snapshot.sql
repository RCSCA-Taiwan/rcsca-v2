create function public.admin_group_buy_payout_preview_register_v3(p_offset integer)
returns table(proposal_id uuid,snapshot_id uuid,title text,confirmed_at timestamptz,amount numeric,reference text,
  captured_at timestamptz,product_net numeric,shipping_balance numeric)
language sql stable security definer set search_path=''
as $$
  select r.*,s.captured_at,(s.review->>'estimated_product_net')::numeric,(s.review->>'shipping_balance')::numeric
  from public.admin_group_buy_payout_preview_register_v2(p_offset) r
  join private.group_buy_v2_formal_settlement_snapshots s on s.id=r.snapshot_id and s.proposal_id=r.proposal_id
  order by r.confirmed_at desc,r.proposal_id desc;
$$;
revoke all on function public.admin_group_buy_payout_preview_register_v3(integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_payout_preview_register_v3(integer) to authenticated;
