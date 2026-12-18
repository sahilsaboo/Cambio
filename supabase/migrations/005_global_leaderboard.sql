-- Global leaderboard and per-player totals, readable by anyone.
-- Like get_rivalry_summary, they return only display names and aggregate counts.
--
-- Definitions (shared by both functions through player_totals):
--   games_played   = rows in game_players for the player
--   game_wins      = those rows with is_winner (a shared win counts for each winner)
--   matches_played = match_players rows in completed matches, including players who
--                    left mid-series (same rule as rivalry_totals)
--   match_wins     = completed matches whose winner_player_id is the player
-- Unlike summing rivalry_totals over opponents, a multiplayer game counts once.

create view public.player_totals
with (security_invoker = true)
as
with game_totals as (
  select
    gp.player_id,
    count(*)::integer as games_played,
    count(*) filter (where gp.is_winner)::integer as game_wins
  from public.game_players gp
  group by gp.player_id
),
match_totals as (
  select
    mp.player_id,
    count(*)::integer as matches_played,
    count(*) filter (where m.winner_player_id = mp.player_id)::integer as match_wins
  from public.match_players mp
  join public.matches m on m.id = mp.match_id
  where m.status = 'complete'
  group by mp.player_id
)
select
  p.id as player_id,
  p.display_name,
  p.normalized_name,
  coalesce(g.games_played, 0) as games_played,
  coalesce(g.game_wins, 0) as game_wins,
  coalesce(mt.matches_played, 0) as matches_played,
  coalesce(mt.match_wins, 0) as match_wins
from public.players p
left join game_totals g on g.player_id = p.id
left join match_totals mt on mt.player_id = p.id
-- Players appear once they have a recorded game or a completed match.
where g.player_id is not null or mt.player_id is not null;

-- Ranking: game wins, then game win rate, then case-insensitive name.
create or replace function public.get_leaderboard(p_limit integer default 10)
returns table (
  display_name text,
  games_played integer,
  game_wins integer,
  matches_played integer,
  match_wins integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select t.display_name, t.games_played, t.game_wins, t.matches_played, t.match_wins
  from public.player_totals t
  order by
    t.game_wins desc,
    t.game_wins::numeric / nullif(t.games_played, 0) desc nulls last,
    t.normalized_name
  -- Clamp so an anonymous caller cannot page through every recorded name at once.
  limit least(greatest(coalesce(p_limit, 10), 1), 50);
$$;

-- Always exactly one row; unknown names get zeros so the client needs no special case.
create or replace function public.get_player_totals(p_player_name text)
returns table (
  games_played integer,
  game_wins integer,
  matches_played integer,
  match_wins integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    coalesce(t.games_played, 0),
    coalesce(t.game_wins, 0),
    coalesce(t.matches_played, 0),
    coalesce(t.match_wins, 0)
  from (select 1) as one_row
  left join public.player_totals t
    on t.normalized_name = public.normalize_player_name(p_player_name);
$$;

revoke all on public.player_totals from public, anon, authenticated;
grant select on public.player_totals to service_role;
revoke all on function public.get_leaderboard(integer) from public, authenticated;
grant execute on function public.get_leaderboard(integer) to anon, authenticated, service_role;
revoke all on function public.get_player_totals(text) from public, authenticated;
grant execute on function public.get_player_totals(text) to anon, authenticated, service_role;
