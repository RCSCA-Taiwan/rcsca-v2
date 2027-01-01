insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('group-buy-application-photos','group-buy-application-photos',false,2097152,array['image/jpeg']);

create table private.group_buy_application_photos_v2 (
 proposal_id uuid not null references public.group_buy_proposals_v2(id),
 storage_path text not null unique,
 display_order smallint not null check(display_order between 1 and 5),
 primary key(proposal_id,display_order)
);
alter table private.group_buy_application_photos_v2 enable row level security;
revoke all on private.group_buy_application_photos_v2 from public,anon,authenticated,service_role;

create function private.group_buy_application_photo_readable_v2(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
 select auth.uid() is not null and (
   split_part(p_path,'/',1)=auth.uid()::text
   or (private.is_admin('admin') and exists(
     select 1 from private.group_buy_application_photos_v2 where storage_path=p_path
   ))
 )
$$;
revoke all on function private.group_buy_application_photo_readable_v2(text) from public,anon,authenticated,service_role;
grant execute on function private.group_buy_application_photo_readable_v2(text) to authenticated;

create policy "group buy application photo read" on storage.objects for select to authenticated
using (bucket_id='group-buy-application-photos' and private.group_buy_application_photo_readable_v2(name));

create policy "group buy application photo upload" on storage.objects for insert to authenticated
with check (
 bucket_id='group-buy-application-photos'
 and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
 and split_part(name,'/',1)=auth.uid()::text
 and public.group_buy_application_options_v2()->>'enabled'='true'
);

create function public.submit_group_buy_application_with_photos_v2(
 p_request uuid,p_enterprise uuid,p_application jsonb,p_photos text[]
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_paths text[]:=coalesce(p_photos,array[]::text[]);
 v_proposal uuid;
 v_existing text[];
begin
 if v_actor is null or cardinality(v_paths)>5 or coalesce(array_ndims(v_paths),1)<>1
   or cardinality(v_paths)<>(select count(distinct path) from unnest(v_paths) path)
   or exists(select 1 from unnest(v_paths) path where path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
     or split_part(path,'/',1)<>v_actor::text)
 then raise exception 'invalid_group_buy_photos'; end if;

 -- The submission function serializes by applicant and includes the paths in its idempotency payload.
 v_proposal:=public.submit_group_buy_application_v2(p_request,p_enterprise,
   case when cardinality(v_paths)=0 then p_application
        else p_application||jsonb_build_object('photo_paths',to_jsonb(v_paths)) end);
 select array(select storage_path from private.group_buy_application_photos_v2
   where proposal_id=v_proposal order by display_order) into v_existing;
 if v_existing=v_paths then return v_proposal; end if;
 if cardinality(v_existing)>0 or exists (
   select 1 from unnest(v_paths) path
   where not exists(select 1 from storage.objects o where o.bucket_id='group-buy-application-photos' and o.name=path)
      or exists(select 1 from private.group_buy_application_photos_v2 x where x.storage_path=path)
 ) then raise exception 'invalid_group_buy_photos'; end if;

 insert into private.group_buy_application_photos_v2(proposal_id,storage_path,display_order)
 select v_proposal,path,ordinal::smallint from unnest(v_paths) with ordinality as paths(path,ordinal);
 return v_proposal;
end;
$$;

create function public.group_buy_application_photo_paths_v2(p_proposal uuid)
returns text[] language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not exists (
   select 1 from public.group_buy_proposals_v2 p where p.id=p_proposal
     and (p.proposer_user_id=auth.uid() or private.is_admin('admin'))
 ) then raise exception 'group_buy_application_unavailable'; end if;
 return array(select storage_path from private.group_buy_application_photos_v2
   where proposal_id=p_proposal order by display_order);
end;
$$;

revoke all on function public.submit_group_buy_application_with_photos_v2(uuid,uuid,jsonb,text[]),
 public.group_buy_application_photo_paths_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.submit_group_buy_application_with_photos_v2(uuid,uuid,jsonb,text[]),
 public.group_buy_application_photo_paths_v2(uuid) to authenticated;
-- Prevent direct submission from bypassing the attachment transaction.
revoke all on function public.submit_group_buy_application_v2(uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
