create function public.admin_group_buy_payout_preview_export_v2(p_kind text,p_lookup text,p_from date,p_through date)
returns jsonb language sql stable security definer set search_path=''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'proposal_id',r.proposal_id,'snapshot_id',r.snapshot_id,'title',r.title,
    'confirmed_at',r.confirmed_at,'amount',r.amount,'reference',r.reference
  ) order by r.confirmed_at desc,r.proposal_id desc),'[]'::jsonb)
  from private.group_buy_filtered_payout_previews_v2(p_kind,p_lookup,p_from,p_through) r;
$$;
revoke all on function public.admin_group_buy_payout_preview_export_v2(text,text,date,date) from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_payout_preview_export_v2(text,text,date,date) to authenticated;
