-- Vinyle Scan: database for one or more friends' groups.
-- Paste this whole file in Supabase → SQL Editor → New query → Run.
--
-- Access rule: the app sends the group code in an "x-group-code" header and
-- every table only shows/accepts rows of that group. Without the code, the
-- data cannot be read. Inside a group, anyone can act for anyone (accepted
-- limit in the spec: friends only, no sensitive data).

create or replace function public.request_group_code() returns text
language sql stable as $$
  select coalesce(current_setting('request.headers', true)::json ->> 'x-group-code', '')
$$;

create table if not exists public.members (
  id uuid primary key default gen_random_uuid(),
  group_code text not null check (length(group_code) between 4 and 64),
  name text not null check (length(name) between 1 and 30),
  created_at timestamptz not null default now(),
  unique (group_code, name)
);

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  group_code text not null,
  member_id uuid not null references public.members(id) on delete cascade,
  list text not null check (list in ('collection', 'wishlist')),
  source text, source_id text, album_key text, title_key text, barcode text,
  title text, artist text, year text, country text, label text, catno text,
  format text, cover_url text, url text,
  added_at timestamptz not null default now()
);

create index if not exists items_group_idx on public.items (group_code);
create index if not exists members_group_idx on public.members (group_code);

alter table public.members enable row level security;
alter table public.items enable row level security;

drop policy if exists "own group" on public.members;
create policy "own group" on public.members for all to anon
  using (group_code = public.request_group_code())
  with check (group_code = public.request_group_code());

drop policy if exists "own group" on public.items;
create policy "own group" on public.items for all to anon
  using (group_code = public.request_group_code())
  with check (
    group_code = public.request_group_code()
    and exists (select 1 from public.members m where m.id = member_id and m.group_code = items.group_code)
  );

grant select, insert, update, delete on public.members, public.items to anon;
