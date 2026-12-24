create table private.group_buy_preview_order_terms_v2 (
 order_id uuid primary key references public.group_buy_v2_orders(id),
 terms_version text not null check(terms_version ~ '^[0-9a-f]{64}$'),
 terms jsonb not null check(jsonb_typeof(terms)='object'),
 accepted_at timestamptz not null default clock_timestamp()
);
alter table private.group_buy_preview_order_terms_v2 enable row level security;
revoke all on private.group_buy_preview_order_terms_v2 from public,anon,authenticated,service_role;

create or replace function public.member_group_buy_preview_details_v2(p_proposal uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare v_proposal public.group_buy_proposals_v2%rowtype; v_details jsonb;
begin
 select * into v_proposal from public.group_buy_proposals_v2
 where id=p_proposal and status='scheduled';
 if not found or not private.group_buy_checkout_preview_allowed_v2(p_proposal,auth.uid())
 then raise exception 'group_buy_preview_unavailable'; end if;

 v_details:=jsonb_build_object(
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
 return v_details||jsonb_build_object('terms_version',
   encode(sha256(convert_to((v_details-'photo_paths')::text,'UTF8')),'hex'));
end;
$$;

create function public.member_confirm_group_buy_preview_checkout_v2(
 p_proposal uuid,p_request uuid,p_quantity integer,p_fee numeric,p_delivery jsonb,p_terms_version text
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_order public.group_buy_v2_orders%rowtype;
 v_saved text;
 v_details jsonb;
 v_order_id uuid;
begin
 if v_actor is null or p_request is null or coalesce(p_terms_version,'') !~ '^[0-9a-f]{64}$'
 then raise exception 'group_buy_preview_terms_required'; end if;
 -- Match checkout's advisory lock and proposal lock order.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_actor::text||':'||p_request::text,0));
 perform 1 from public.group_buy_proposals_v2 where id=p_proposal and status='scheduled' for update;
 if not found or not private.group_buy_checkout_preview_allowed_v2(p_proposal,v_actor)
 then raise exception 'group_buy_preview_unavailable'; end if;

 select * into v_order from public.group_buy_v2_orders where buyer_id=v_actor and request_id=p_request;
 if found then
   if not v_order.is_preview or v_order.proposal_id<>p_proposal then raise exception 'Idempotency conflict'; end if;
   select terms_version into v_saved from private.group_buy_preview_order_terms_v2 where order_id=v_order.id;
   if not found then
     -- A pre-existing reservation may be retried, but cannot acquire a retroactive terms record.
     return public.member_group_buy_preview_checkout_v2(p_proposal,p_request,p_quantity,p_fee,p_delivery);
   end if;
   if v_saved<>p_terms_version then raise exception 'group_buy_preview_terms_changed'; end if;
   return public.member_group_buy_preview_checkout_v2(p_proposal,p_request,p_quantity,p_fee,p_delivery);
 end if;

 v_details:=public.member_group_buy_preview_details_v2(p_proposal);
 if v_details->>'terms_version' is distinct from p_terms_version then raise exception 'group_buy_preview_terms_changed'; end if;
 v_order_id:=public.member_group_buy_preview_checkout_v2(p_proposal,p_request,p_quantity,p_fee,p_delivery);
 insert into private.group_buy_preview_order_terms_v2(order_id,terms_version,terms)
 values(v_order_id,p_terms_version,v_details-'photo_paths'-'terms_version');
 return v_order_id;
end;
$$;

create function public.member_group_buy_preview_order_terms_v2(p_order uuid)
returns jsonb language sql stable security definer set search_path=''
as $$
 select jsonb_build_object('terms',t.terms,'accepted_at',t.accepted_at)
 from private.group_buy_preview_order_terms_v2 t
 join public.group_buy_v2_orders o on o.id=t.order_id and o.is_preview
 where o.id=p_order and o.buyer_id=auth.uid()
$$;
revoke all on function public.member_group_buy_preview_checkout_v2(uuid,uuid,integer,numeric,jsonb)
 from public,anon,authenticated,service_role;
revoke all on function public.member_confirm_group_buy_preview_checkout_v2(uuid,uuid,integer,numeric,jsonb,text),
 public.member_group_buy_preview_order_terms_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.member_confirm_group_buy_preview_checkout_v2(uuid,uuid,integer,numeric,jsonb,text),
 public.member_group_buy_preview_order_terms_v2(uuid) to authenticated;
