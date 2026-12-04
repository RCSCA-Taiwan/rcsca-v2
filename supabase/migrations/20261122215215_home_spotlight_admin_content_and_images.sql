-- Recovered verbatim from recorded production migration 20261122215215 for isolated replay.
create table if not exists public.home_spotlight_items(
 id uuid primary key default gen_random_uuid(),
 category text not null check(category in ('event','group_buy','public_pool')),
 title text not null,
 summary text,
 image_path text,
 target_url text not null,
 priority integer not null default 0,
 is_published boolean not null default false,
 starts_at timestamptz,
 ends_at timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 constraint spotlight_internal_url check(target_url ~ '^/[a-zA-Z0-9/_#?=&%-]*$')
);
alter table public.home_spotlight_items enable row level security;
create policy "public sees active spotlights" on public.home_spotlight_items for select to anon,authenticated using(is_published=true and (starts_at is null or starts_at<=now()) and (ends_at is null or ends_at>=now()));
create policy "admins manage spotlights" on public.home_spotlight_items for all to authenticated using(exists(select 1 from public.admin_roles a where a.user_id=(select auth.uid()))) with check(exists(select 1 from public.admin_roles a where a.user_id=(select auth.uid())));
grant select on public.home_spotlight_items to anon,authenticated;
grant insert,update,delete on public.home_spotlight_items to authenticated;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('home-spotlight','home-spotlight',true,10485760,array['image/jpeg','image/png','image/webp']) on conflict(id) do update set public=true,file_size_limit=10485760,allowed_mime_types=excluded.allowed_mime_types;
create policy "admin upload home spotlight images" on storage.objects for insert to authenticated with check(bucket_id='home-spotlight' and exists(select 1 from public.admin_roles a where a.user_id=(select auth.uid())));
create policy "public read home spotlight images" on storage.objects for select to anon,authenticated using(bucket_id='home-spotlight');
