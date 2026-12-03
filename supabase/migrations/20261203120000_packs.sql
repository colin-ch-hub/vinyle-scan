-- Vinyle Scan: daily packs (collectible virtual records).
-- Paste in Supabase → SQL Editor → Run (after schema.sql). Safe to run twice.
--
-- A pack is drawn by the database: it stores a random seed, and the app
-- derives the 5 records from that seed and the published catalog. The
-- function refuses more than 10 packs per member per day (Paris time), so
-- reloading the page or calling the API by hand cannot give extra packs.

create table if not exists public.packs (
  id uuid primary key default gen_random_uuid(),
  group_code text not null,
  member_id uuid not null references public.members(id) on delete cascade,
  day date not null,
  seed text not null,
  catalog_version int not null,
  opened_at timestamptz not null default now()
);

create index if not exists packs_group_idx on public.packs (group_code);
create index if not exists packs_member_day_idx on public.packs (member_id, day);

alter table public.packs enable row level security;

drop policy if exists "read own group" on public.packs;
create policy "read own group" on public.packs for select to anon
  using (group_code = public.request_group_code());

grant select on public.packs to anon;

create or replace function public.open_pack(p_member uuid, p_catalog_version int)
returns public.packs
language plpgsql
security definer
set search_path = public
as $$
declare
  g text := public.request_group_code();
  d date := (now() at time zone 'Europe/Paris')::date;
  n int;
  r public.packs;
begin
  if not exists (select 1 from public.members where id = p_member and group_code = g) then
    raise exception 'Membre inconnu dans ce groupe';
  end if;
  -- One pack at a time per member, so two quick taps cannot exceed the limit.
  perform pg_advisory_xact_lock(hashtext(p_member::text));
  select count(*) into n from public.packs where member_id = p_member and day = d;
  if n >= 10 then
    raise exception 'Plus de packs aujourd''hui, reviens demain !';
  end if;
  insert into public.packs (group_code, member_id, day, seed, catalog_version)
  values (g, p_member, d, replace(gen_random_uuid()::text, '-', ''), p_catalog_version)
  returning * into r;
  return r;
end;
$$;

revoke all on function public.open_pack(uuid, int) from public;
grant execute on function public.open_pack(uuid, int) to anon;
