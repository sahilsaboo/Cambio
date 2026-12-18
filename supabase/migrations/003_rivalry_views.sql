create view public.rivalry_totals
with (security_invoker = true)
as
with outcomes as (
  select
    'game'::text as level,
    subject.player_id,
    opponent.player_id as opponent_id,
    case
      when subject.is_winner and not opponent.is_winner then 'win'
      when not subject.is_winner and opponent.is_winner then 'loss'
      else 'draw'
    end as outcome
  from public.game_players subject
  join public.game_players opponent
    on opponent.game_id = subject.game_id and opponent.player_id <> subject.player_id
  union all
  select
    'match'::text as level,
    subject.player_id,
    opponent.player_id as opponent_id,
    case
      when tracked_match.winner_player_id = subject.player_id then 'win'
      when tracked_match.winner_player_id = opponent.player_id then 'loss'
      else 'draw'
    end as outcome
  from public.matches tracked_match
  join public.match_players subject on subject.match_id = tracked_match.id
  join public.match_players opponent
    on opponent.match_id = tracked_match.id and opponent.player_id <> subject.player_id
  where tracked_match.status = 'complete'
)
select
  player_id,
  opponent_id,
  count(*) filter (where level = 'game')::integer as games_played,
  count(*) filter (where level = 'game' and outcome = 'win')::integer as game_wins,
  count(*) filter (where level = 'game' and outcome = 'loss')::integer as game_losses,
  count(*) filter (where level = 'game' and outcome = 'draw')::integer as game_draws,
  count(*) filter (where level = 'match')::integer as matches_played,
  count(*) filter (where level = 'match' and outcome = 'win')::integer as match_wins,
  count(*) filter (where level = 'match' and outcome = 'loss')::integer as match_losses,
  count(*) filter (where level = 'match' and outcome = 'draw')::integer as match_draws
from outcomes
group by player_id, opponent_id;

create or replace function public.get_rivalry_summary(p_player_name text)
returns table (
  opponent_name text,
  games_played integer,
  game_wins integer,
  game_losses integer,
  game_draws integer,
  matches_played integer,
  match_wins integer,
  match_losses integer,
  match_draws integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    opponent.display_name,
    totals.games_played,
    totals.game_wins,
    totals.game_losses,
    totals.game_draws,
    totals.matches_played,
    totals.match_wins,
    totals.match_losses,
    totals.match_draws
  from public.players player
  join public.rivalry_totals totals on totals.player_id = player.id
  join public.players opponent on opponent.id = totals.opponent_id
  where player.normalized_name = public.normalize_player_name(p_player_name)
  order by totals.games_played desc, opponent.normalized_name;
$$;

revoke all on public.rivalry_totals from public, anon, authenticated;
grant select on public.rivalry_totals to service_role;
revoke all on function public.get_rivalry_summary(text) from public, authenticated;
grant execute on function public.get_rivalry_summary(text) to anon, authenticated, service_role;
