create extension if not exists pgcrypto;

create or replace function public.normalize_player_name(value text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select lower(regexp_replace(trim(value), '\s+', ' ', 'g'));
$$;

create table public.players (
  id uuid primary key default gen_random_uuid(),
  display_name text not null check (char_length(trim(display_name)) between 1 and 32),
  normalized_name text generated always as (public.normalize_player_name(display_name)) stored,
  created_at timestamptz not null default now(),
  unique (normalized_name)
);

create table public.matches (
  id uuid primary key default gen_random_uuid(),
  authority_match_id text not null unique,
  authority_room_id text not null,
  status text not null default 'active' check (status in ('active', 'extension_pending', 'complete')),
  initial_best_of integer not null check (initial_best_of > 0),
  current_best_of integer not null check (current_best_of > 0),
  winner_player_id uuid references public.players(id),
  revision integer not null default 0 check (revision >= 0),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  completion_fingerprint text,
  check ((status = 'complete') = (completed_at is not null)),
  check (completed_at is null or completion_fingerprint is not null)
);

create table public.match_players (
  match_id uuid not null references public.matches(id) on delete restrict,
  player_id uuid not null references public.players(id) on delete restrict,
  seat integer not null check (seat >= 0),
  primary key (match_id, player_id),
  unique (match_id, seat)
);

create table public.match_format_changes (
  match_id uuid not null references public.matches(id) on delete restrict,
  sequence integer not null check (sequence >= 0),
  best_of integer not null check (best_of > 0),
  changed_by_player_id uuid references public.players(id),
  changed_at timestamptz not null default now(),
  primary key (match_id, sequence)
);

create table public.match_extensions (
  match_id uuid not null references public.matches(id) on delete restrict,
  sequence integer not null check (sequence > 0),
  proposed_best_of integer not null check (proposed_best_of > 0),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  offered_at timestamptz not null default now(),
  resolved_at timestamptz,
  primary key (match_id, sequence),
  check ((status = 'pending') = (resolved_at is null))
);

create table public.match_extension_votes (
  match_id uuid not null,
  extension_sequence integer not null,
  player_id uuid not null references public.players(id) on delete restrict,
  accepted boolean not null,
  voted_at timestamptz not null default now(),
  primary key (match_id, extension_sequence, player_id),
  foreign key (match_id, extension_sequence)
    references public.match_extensions(match_id, sequence) on delete restrict
);

create table public.games (
  id uuid primary key default gen_random_uuid(),
  authority_game_id text not null unique,
  authority_room_id text not null,
  match_id uuid references public.matches(id) on delete restrict,
  game_number integer check (game_number > 0),
  caller_player_id uuid not null references public.players(id) on delete restrict,
  started_at timestamptz,
  completed_at timestamptz not null default now(),
  completion_fingerprint text not null
);

create table public.game_players (
  game_id uuid not null references public.games(id) on delete restrict,
  player_id uuid not null references public.players(id) on delete restrict,
  seat integer not null check (seat >= 0),
  final_score integer not null,
  final_card_count integer not null check (final_card_count >= 0),
  is_winner boolean not null,
  called_cambio boolean not null default false,
  primary key (game_id, player_id),
  unique (game_id, seat)
);

create index games_match_id_idx on public.games(match_id);
create unique index games_match_number_unique on public.games(match_id, game_number)
where match_id is not null;
create index game_players_player_id_idx on public.game_players(player_id);
create index match_players_player_id_idx on public.match_players(player_id);

create or replace function public.reject_ledger_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '55000';
end;
$$;

create trigger games_are_immutable
before update or delete on public.games
for each row execute function public.reject_ledger_mutation();

create trigger game_players_are_immutable
before update or delete on public.game_players
for each row execute function public.reject_ledger_mutation();

create trigger match_format_changes_are_immutable
before update or delete on public.match_format_changes
for each row execute function public.reject_ledger_mutation();

create trigger match_extension_votes_are_immutable
before update or delete on public.match_extension_votes
for each row execute function public.reject_ledger_mutation();

create or replace function public.protect_completed_match()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'matches cannot be deleted' using errcode = '55000';
  end if;
  if old.status = 'complete' then
    raise exception 'completed matches are immutable' using errcode = '55000';
  end if;
  return new;
end;
$$;

create trigger completed_matches_are_immutable
before update or delete on public.matches
for each row execute function public.protect_completed_match();

alter table public.players enable row level security;
alter table public.matches enable row level security;
alter table public.match_players enable row level security;
alter table public.match_format_changes enable row level security;
alter table public.match_extensions enable row level security;
alter table public.match_extension_votes enable row level security;
alter table public.games enable row level security;
alter table public.game_players enable row level security;

revoke all on table
  public.players,
  public.matches,
  public.match_players,
  public.match_format_changes,
  public.match_extensions,
  public.match_extension_votes,
  public.games,
  public.game_players
from anon, authenticated;

grant select, insert on public.players to service_role;
grant select, insert, update on public.matches to service_role;
grant select, insert on public.match_players to service_role;
grant select, insert on public.match_format_changes to service_role;
grant select, insert, update on public.match_extensions to service_role;
grant select, insert on public.match_extension_votes to service_role;
grant select, insert on public.games to service_role;
grant select, insert on public.game_players to service_role;
