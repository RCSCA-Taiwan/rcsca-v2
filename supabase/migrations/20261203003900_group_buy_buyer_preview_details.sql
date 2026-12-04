create or replace function private.group_buy_application_photo_readable_v2(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
 select auth.uid() is not null and (
   split_part(p_path,'/',1)=auth.uid()::text
   or (private.is_admin('admin') and exists(
     select 1 from private.group_buy_application_photos_v2 where storage_path=p_path
   ))
   or exists (
     select 1 from private.group_buy_application_photos_v2 a
     join public.group_buy_proposals_v2 p on p.id=a.proposal_id
     where a.storage_path=p_path and a.contribution_id is null and p.status='scheduled'
       and private.group_buy_checkout_preview_allowed_v2(p.id,auth.uid())
   )
 )
$$;

create function public.member_group_buy_preview_details_v2(p_proposal uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare v_proposal public.group_buy_proposals_v2%rowtype;
begin
 select * into v_proposal from public.group_buy_proposals_v2
 where id=p_proposal and status='scheduled';
 if not found or not private.group_buy_checkout_preview_allowed_v2(p_proposal,auth.uid())
 then raise exception 'group_buy_preview_unavailable'; end if;

 return jsonb_build_object(
   'title',v_proposal.title,'description',v_proposal.description,'item_type',v_proposal.item_type,
   'retail_price',v_proposal.retail_price,'group_price',v_proposal.group_price,
   'quantity_limit',v_proposal.quantity_limit,'per_buyer_limit',v_proposal.per_buyer_limit,
   'fulfillment_terms',v_proposal.fulfillment_terms,'return_terms',v_proposal.return_terms,
   'shipping',coalesce((
     select jsonb_agg(jsonb_build_object('method',s.method,'fee_per_box',s.fee,
       'units_per_box',s.units_per_box,'free_from_units',s.free_from_units) order by s.method)
     from public.group_buy_v2_shipping_quotes s where s.proposal_id=p_proposal
   ),'[]'::jsonb),
   'photo_paths',coalesce((
     select jsonb_agg(a.storage_path order by a.display_order)
     from private.group_buy_application_photos_v2 a where a.proposal_id=p_proposal and a.contribution_id is null
   ),'[]'::jsonb)
 );
end;
$$;
revoke all on function public.member_group_buy_preview_details_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.member_group_buy_preview_details_v2(uuid) to authenticated;
