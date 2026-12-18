-- Global leaderboard: the top players by completed-game wins, readable by anyone.
-- Like get_rivalry_summary, it returns only display names and aggregate counts.
--
-- Definitions:
--   games_played   = rows in game_players for the player
--   game_wins      = those rows with is_winner (a shared win counts for each winner)
--   matches_played = match_players rows in completed matches, including players who
--                    left mid-series (same rule as rivalry_totals)
--   match_wins     = completed matches whose winner_player_id is the player
-- Players appear once they have at least one recorded game or completed match.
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
    p.display_name,
    coalesce(g.games_played, 0),
    coalesce(g.game_wins, 0),
    coalesce(mt.matches_played, 0),
    coalesce(mt.match_wins, 0)
  from public.players p
  left join game_totals g on g.player_id = p.id
  left join match_totals mt on mt.player_id = p.id
  where g.player_id is not null or mt.player_id is not null
  order by
    coalesce(g.game_wins, 0) desc,
    g.game_wins::numeric / nullif(g.games_played, 0) desc nulls last,
    p.normalized_name
  -- Clamp so an anonymous caller cannot page through every recorded name at once.
  limit least(greatest(coalesce(p_limit, 10), 1), 50);
$$;

revoke all on function public.get_leaderboard(integer) from public, authenticated;
grant execute on function public.get_leaderboard(integer) to anon, authenticated, service_role;
