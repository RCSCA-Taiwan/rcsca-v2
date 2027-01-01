create table private.enterprise_service_delivery_reviews_v2 (
  issuance_id uuid primary key references private.enterprise_service_issuances_v2(id),
  confirmed_at timestamptz,
  disputed_at timestamptz,
  dispute_note text,
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id),
  resolution_note text,
  check (confirmed_at is not null or disputed_at is not null),
  check ((disputed_at is null) = (dispute_note is null)),
  check ((resolved_at is null) = (resolution_note is null) and (resolved_at is null) = (resolved_by is null)),
  check (resolved_at is null or disputed_at is not null),
  check (length(dispute_note) between 1 and 2000),
  check (length(resolution_note) between 1 and 2000)
);
alter table private.enterprise_service_delivery_reviews_v2 enable row level security;
revoke all on private.enterprise_service_delivery_reviews_v2 from public,anon,authenticated,service_role;

create function public.member_record_service_delivery_v2(p_issuance uuid,p_dispute_note text)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_dispute_note,'')),'');
  v_review private.enterprise_service_delivery_reviews_v2%rowtype;
begin
  if v_actor is null then raise exception 'login_required'; end if;
  if (p_dispute_note is not null and v_note is null) or length(v_note)>2000
  then raise exception 'invalid_service_delivery_note'; end if;

  perform 1 from private.enterprise_service_issuances_v2 i
  join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  where i.id=p_issuance and i.user_id=v_actor and a.released_at is null and v.status='redeemed'
  for update of v;
  if not found then raise exception 'service_delivery_unavailable'; end if;

  select * into v_review from private.enterprise_service_delivery_reviews_v2 where issuance_id=p_issuance;
  if v_note is null and v_review.confirmed_at is not null then return; end if;
  if v_note is not null and v_review.disputed_at is not null and v_review.dispute_note=v_note then return; end if;
  if v_review.disputed_at is not null then raise exception 'service_delivery_dispute_already_recorded'; end if;

  if v_note is null then
    insert into private.enterprise_service_delivery_reviews_v2(issuance_id,confirmed_at)
    values(p_issuance,clock_timestamp());
  else
    insert into private.enterprise_service_delivery_reviews_v2(issuance_id,disputed_at,dispute_note)
    values(p_issuance,clock_timestamp(),v_note)
    on conflict (issuance_id) do update set disputed_at=excluded.disputed_at,dispute_note=excluded.dispute_note;
  end if;
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'member',case when v_note is null then 'enterprise_service_delivery_confirmed_v2'
    else 'enterprise_service_delivery_disputed_v2' end,'enterprise_service_issuance',p_issuance::text);
end;
$$;

create function public.admin_resolve_service_delivery_dispute_v2(p_issuance uuid,p_resolution text)
returns void language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_note text := btrim(coalesce(p_resolution,''));
  v_review private.enterprise_service_delivery_reviews_v2%rowtype;
begin
  if v_actor is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  if length(v_note) not between 1 and 2000 then raise exception 'invalid_service_delivery_note'; end if;

  select * into v_review from private.enterprise_service_delivery_reviews_v2
  where issuance_id=p_issuance and disputed_at is not null for update;
  if not found then raise exception 'service_delivery_dispute_unavailable'; end if;
  if v_review.resolved_at is not null then
    if v_review.resolved_by=v_actor and v_review.resolution_note=v_note then return; end if;
    raise exception 'service_delivery_dispute_already_resolved';
  end if;

  update private.enterprise_service_delivery_reviews_v2
  set resolved_at=clock_timestamp(),resolved_by=v_actor,resolution_note=v_note
  where issuance_id=p_issuance;
  insert into public.audit_logs(actor_user_id,actor_role,action,subject_type,subject_id)
  values(v_actor,'admin','enterprise_service_delivery_dispute_resolved_v2','enterprise_service_issuance',p_issuance::text);
end;
$$;

create function public.member_enterprise_service_voucher_details_v4()
returns table (
  issuance_id uuid,title text,points integer,status text,valid_until date,
  serial_number text,booking_conditions text,included_services text,valid_from date,
  booking_enabled boolean,preissued boolean,delivery_status text,resolution_note text
)
language sql stable security definer set search_path=''
as $$
  select d.issuance_id,d.title,d.points,d.status,d.valid_until,d.serial_number,d.booking_conditions,
    d.included_services,d.valid_from,d.booking_enabled,d.preissued,
    case when r.resolved_at is not null then 'resolved' when r.disputed_at is not null then 'disputed'
      when r.confirmed_at is not null then 'confirmed' when d.status='redeemed' then 'pending' end,
    r.resolution_note
  from public.member_enterprise_service_voucher_details_v3() with ordinality d
  left join private.enterprise_service_delivery_reviews_v2 r on r.issuance_id=d.issuance_id
  order by d.ordinality;
$$;

create function public.admin_enterprise_service_issuance_details_v4()
returns table (
  issuance_id uuid,title text,points integer,status text,valid_until date,
  refunded_points integer,points_expires_at timestamptz,cancelled_at timestamptz,
  provider_check_required boolean,provider_reference text,provider_verified_at timestamptz,
  delivery_status text,dispute_note text,resolution_note text
)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin('admin') then raise exception 'admin_required'; end if;
  return query
  select i.id,c.title,i.points,v.status::text,v.valid_until,t.points::integer,t.expires_at,i.cancelled_at,
    (v.status='issued' and pc.first_revealed_at is not null),p.reference_note,p.verified_at,
    case when r.resolved_at is not null then 'resolved' when r.disputed_at is not null then 'disputed'
      when r.confirmed_at is not null then 'confirmed' when v.status='redeemed' then 'pending' end,
    r.dispute_note,r.resolution_note
  from private.enterprise_service_issuances_v2 i
  join public.reward_catalog c on c.id=i.reward_id
  join public.enterprise_service_assignments_v2 a on a.issuance_id=i.id
  join public.enterprise_service_vouchers v on v.id=a.voucher_id
  left join private.enterprise_preissued_service_credentials_v2 pc on pc.receipt_id=v.receipt_id
  left join private.enterprise_service_provider_refund_checks_v2 p on p.issuance_id=i.id
  left join private.enterprise_service_delivery_reviews_v2 r on r.issuance_id=i.id
  left join public.point_transactions t on t.source_id=i.id and t.user_id=i.user_id
    and t.source_type='enterprise_service_refund_v2' and t.tx_type='adjust'
    and t.points=i.points and t.expires_at=i.points_expires_at and i.cancelled_at is not null
  order by (r.disputed_at is not null and r.resolved_at is null) desc,(v.status='issued') desc,a.assigned_at desc,i.id
  limit 100;
end;
$$;

revoke all on function public.member_record_service_delivery_v2(uuid,text),
  public.admin_resolve_service_delivery_dispute_v2(uuid,text),
  public.member_enterprise_service_voucher_details_v4(),public.admin_enterprise_service_issuance_details_v4()
  from public,anon,authenticated,service_role;
grant execute on function public.member_record_service_delivery_v2(uuid,text),
  public.admin_resolve_service_delivery_dispute_v2(uuid,text),
  public.member_enterprise_service_voucher_details_v4(),public.admin_enterprise_service_issuance_details_v4()
  to authenticated;
