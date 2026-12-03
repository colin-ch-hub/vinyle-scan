-- Vinyle Scan: card trades between friends.
-- Paste in Supabase → SQL Editor → Run (after packs.sql). Safe to run twice.
--
-- A trade is proposed by one member (from_member gives give_card, asks for
-- want_card) and accepted or declined by the other. The app replays packs
-- and accepted trades in time order; a trade that one side could not honour
-- when it was accepted is ignored, so a forged trade cannot create cards.

create table if not exists public.trades (
  id uuid primary key default gen_random_uuid(),
  group_code text not null,
  from_member uuid not null references public.members(id) on delete cascade,
  to_member uuid not null references public.members(id) on delete cascade,
  give_card text not null check (length(give_card) <= 40),
  want_card text not null check (length(want_card) <= 40),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create index if not exists trades_group_idx on public.trades (group_code);

alter table public.trades enable row level security;

drop policy if exists "read own group" on public.trades;
create policy "read own group" on public.trades for select to anon
  using (group_code = public.request_group_code());

-- Anyone in the group can propose; only pending, undecided rows.
drop policy if exists "propose in own group" on public.trades;
create policy "propose in own group" on public.trades for insert to anon
  with check (
    group_code = public.request_group_code()
    and status = 'pending' and decided_at is null
    and from_member <> to_member
    and exists (select 1 from public.members m where m.id = from_member and m.group_code = trades.group_code)
    and exists (select 1 from public.members m where m.id = to_member and m.group_code = trades.group_code)
  );

grant select, insert on public.trades to anon;

-- Accept / decline (the receiver) or cancel (the proposer). Only once.
create or replace function public.respond_trade(p_trade uuid, p_member uuid, p_action text)
returns public.trades
language plpgsql
security definer
set search_path = public
as $$
declare
  g text := public.request_group_code();
  t public.trades;
begin
  select * into t from public.trades where id = p_trade and group_code = g for update;
  if not found then
    raise exception 'Échange introuvable';
  end if;
  if t.status <> 'pending' then
    raise exception 'Cet échange est déjà terminé';
  end if;
  if p_action in ('accept', 'decline') and p_member <> t.to_member then
    raise exception 'Seul le destinataire peut répondre';
  end if;
  if p_action = 'cancel' and p_member <> t.from_member then
    raise exception 'Seul celui qui propose peut annuler';
  end if;
  update public.trades
     set status = case p_action when 'accept' then 'accepted' when 'decline' then 'declined' when 'cancel' then 'cancelled' end,
         decided_at = clock_timestamp()
   where id = p_trade and p_action in ('accept', 'decline', 'cancel')
  returning * into t;
  if not found then
    raise exception 'Action inconnue';
  end if;
  return t;
end;
$$;

revoke all on function public.respond_trade(uuid, uuid, text) from public;
grant execute on function public.respond_trade(uuid, uuid, text) to anon;
