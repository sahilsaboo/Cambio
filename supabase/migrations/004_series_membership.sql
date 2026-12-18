-- Series membership can change between games: players may join with zero wins,
-- and players who leave are dropped from extension votes. Departed players stay
-- in match_players (with left_at) so their games and match result remain on record.

alter table public.match_players add column left_at timestamptz;

create or replace function public.add_match_player(
  p_authority_match_id text,
  p_display_name text,
  p_seat integer
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  tracked_match public.matches%rowtype;
  participant_id uuid;
begin
  select * into strict tracked_match from public.matches
  where authority_match_id = p_authority_match_id for update;
  if tracked_match.status = 'complete' then
    raise exception 'players cannot join a completed match' using errcode = '55000';
  end if;
  participant_id := public.ensure_named_player(p_display_name);

  if exists (select 1 from public.match_players where match_id = tracked_match.id and player_id = participant_id) then
    -- A returning player keeps their original seat.
    update public.match_players set left_at = null
    where match_id = tracked_match.id and player_id = participant_id;
    return;
  end if;

  insert into public.match_players (match_id, player_id, seat)
  values (tracked_match.id, participant_id, p_seat);
end;
$$;

create or replace function public.leave_match_player(
  p_authority_match_id text,
  p_display_name text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  tracked_match public.matches%rowtype;
  participant_id uuid;
  extension public.match_extensions%rowtype;
begin
  select * into strict tracked_match from public.matches
  where authority_match_id = p_authority_match_id for update;
  if tracked_match.status = 'complete' then
    return 'complete';
  end if;
  participant_id := public.ensure_named_player(p_display_name);
  update public.match_players set left_at = coalesce(left_at, now())
  where match_id = tracked_match.id and player_id = participant_id;

  -- A departing voter can complete a unanimous extension.
  select * into extension from public.match_extensions
  where match_id = tracked_match.id and status = 'pending'
  order by sequence desc limit 1 for update;
  if extension.match_id is not null and not exists (
    select 1 from public.match_players mp
    where mp.match_id = tracked_match.id and mp.left_at is null
      and not exists (
        select 1 from public.match_extension_votes v
        where v.match_id = tracked_match.id and v.extension_sequence = extension.sequence
          and v.player_id = mp.player_id and v.accepted
      )
  ) then
    update public.match_extensions set status = 'accepted', resolved_at = now()
    where match_id = tracked_match.id and sequence = extension.sequence;
    update public.matches set
      status = 'active', current_best_of = extension.proposed_best_of, revision = revision + 1
    where id = tracked_match.id;
    insert into public.match_format_changes (match_id, sequence, best_of)
    values (tracked_match.id, extension.sequence, extension.proposed_best_of)
    on conflict (match_id, sequence) do nothing;
    return 'accepted';
  end if;
  return 'left';
end;
$$;

-- Same as 002, but only current participants vote and count toward unanimity.
create or replace function public.vote_match_extension(
  p_authority_match_id text,
  p_sequence integer,
  p_player_name text,
  p_accepted boolean
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  tracked_match public.matches%rowtype;
  voter_id uuid;
  extension public.match_extensions%rowtype;
  existing_vote boolean;
  participant_count integer;
  vote_count integer;
  all_accepted boolean;
begin
  select * into strict tracked_match from public.matches
  where authority_match_id = p_authority_match_id for update;
  select * into strict extension from public.match_extensions
  where match_id = tracked_match.id and sequence = p_sequence for update;
  if extension.status <> 'pending' then return extension.status; end if;

  voter_id := public.ensure_named_player(p_player_name);
  if not exists (
    select 1 from public.match_players
    where match_id = tracked_match.id and player_id = voter_id and left_at is null
  ) then
    raise exception 'only current match participants may vote' using errcode = '42501';
  end if;

  select accepted into existing_vote from public.match_extension_votes
  where match_id = tracked_match.id and extension_sequence = p_sequence and player_id = voter_id;
  if existing_vote is not null then
    if existing_vote <> p_accepted then
      raise exception 'extension votes are immutable' using errcode = '55000';
    end if;
  else
    insert into public.match_extension_votes (match_id, extension_sequence, player_id, accepted)
    values (tracked_match.id, p_sequence, voter_id, p_accepted);
  end if;

  select count(*) into participant_count from public.match_players
  where match_id = tracked_match.id and left_at is null;
  select count(*), coalesce(bool_and(v.accepted), false) into vote_count, all_accepted
  from public.match_extension_votes v
  join public.match_players mp on mp.match_id = v.match_id and mp.player_id = v.player_id and mp.left_at is null
  where v.match_id = tracked_match.id and v.extension_sequence = p_sequence;

  if not p_accepted then
    update public.match_extensions set status = 'declined', resolved_at = now()
    where match_id = tracked_match.id and sequence = p_sequence;
    return 'declined';
  end if;
  if vote_count = participant_count and all_accepted then
    update public.match_extensions set status = 'accepted', resolved_at = now()
    where match_id = tracked_match.id and sequence = p_sequence;
    update public.matches set
      status = 'active', current_best_of = extension.proposed_best_of, revision = revision + 1
    where id = tracked_match.id;
    insert into public.match_format_changes (match_id, sequence, best_of)
    values (tracked_match.id, p_sequence, extension.proposed_best_of)
    on conflict (match_id, sequence) do nothing;
    return 'accepted';
  end if;
  return 'pending';
end;
$$;

revoke all on function public.add_match_player(text, text, integer) from public, anon, authenticated;
revoke all on function public.leave_match_player(text, text) from public, anon, authenticated;
grant execute on function public.add_match_player(text, text, integer) to service_role;
grant execute on function public.leave_match_player(text, text) to service_role;
