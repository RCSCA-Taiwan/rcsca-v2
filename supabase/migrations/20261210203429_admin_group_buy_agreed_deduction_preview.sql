create function public.admin_group_buy_agreed_deduction_preview_v2(p_proposal uuid,p_deduction numeric)
returns table(product_net numeric,deduction numeric,net_after_deduction numeric,shipping_balance numeric,held boolean)
language plpgsql stable security definer set search_path=''
as $$
declare
  v_review jsonb;
  v_net numeric;
begin
  if not coalesce(private.is_admin('admin'),false) or not exists (
    select 1 from public.group_buy_v2_staff_permissions
    where user_id=auth.uid() and permission='approve_settlement'
  ) then raise exception 'group_buy_settlement_staff_required'; end if;
  if not exists (
    select 1 from private.group_buy_settlement_approval_preview_campaigns_v2 where proposal_id=p_proposal
  ) then return; end if;
  if p_deduction is null or p_deduction<0 or p_deduction>=1000000000000 or p_deduction<>round(p_deduction,2)
  then raise exception 'group_buy_agreed_deduction_invalid_amount'; end if;

  v_review:=private.group_buy_formal_settlement_review_v2(p_proposal);
  if v_review->>'status' not in ('estimated','negative') then return; end if;
  v_net:=(v_review->>'estimated_product_net')::numeric;

  return query select v_net,p_deduction,v_net-p_deduction,
    (v_review->>'shipping_balance')::numeric,v_net-p_deduction<0;
end;
$$;

revoke all on function public.admin_group_buy_agreed_deduction_preview_v2(uuid,numeric)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_group_buy_agreed_deduction_preview_v2(uuid,numeric) to authenticated;
