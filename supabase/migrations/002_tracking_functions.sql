create or replace function public.ensure_named_player(p_display_name text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  player_id uuid;
begin
  if char_length(trim(p_display_name)) not between 1 and 32 then
    raise exception 'display name must contain 1 to 32 characters' using errcode = '22023';
  end if;

  insert into public.players (display_name)
  values (regexp_replace(trim(p_display_name), '\s+', ' ', 'g'))
  on conflict (normalized_name) do nothing
  returning id into player_id;

  if player_id is null then
    select id into strict player_id
    from public.players
    where normalized_name = public.normalize_player_name(p_display_name);
  end if;

  return player_id;
end;
$$;

create or replace function public.start_tracked_match(
  p_authority_match_id text,
  p_authority_room_id text,
  p_best_of integer,
  p_players jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  tracked_match_id uuid;
  existing_room_id text;
  existing_best_of integer;
  participant record;
  participant_id uuid;
begin
  if p_best_of < 1 then
    raise exception 'best_of must be positive' using errcode = '22023';
  end if;
  if jsonb_typeof(p_players) <> 'array' or jsonb_array_length(p_players) < 2 then
    raise exception 'a match requires at least two players' using errcode = '22023';
  end if;

  select id, authority_room_id, initial_best_of
  into tracked_match_id, existing_room_id, existing_best_of
  from public.matches
  where authority_match_id = p_authority_match_id;
  if tracked_match_id is not null then
    if existing_room_id <> p_authority_room_id or existing_best_of <> p_best_of then
      raise exception 'authority_match_id was already started with different settings' using errcode = '23505';
    end if;
    return tracked_match_id;
  end if;

  insert into public.matches (
    authority_match_id, authority_room_id, initial_best_of, current_best_of
  ) values (
    p_authority_match_id, p_authority_room_id, p_best_of, p_best_of
  ) returning id into tracked_match_id;

  for participant in
    select * from jsonb_to_recordset(p_players) as x(display_name text, seat integer)
  loop
    participant_id := public.ensure_named_player(participant.display_name);
    insert into public.match_players (match_id, player_id, seat)
    values (tracked_match_id, participant_id, participant.seat);
  end loop;

  insert into public.match_format_changes (match_id, sequence, best_of)
  values (tracked_match_id, 0, p_best_of);

  return tracked_match_id;
end;
$$;

create or replace function public.record_completed_game(
  p_authority_game_id text,
  p_authority_room_id text,
  p_authority_match_id text,
  p_game_number integer,
  p_caller_name text,
  p_players jsonb,
  p_started_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  tracked_game_id uuid;
  tracked_match_id uuid;
  caller_id uuid;
  participant record;
  participant_id uuid;
  fingerprint text;
  existing_fingerprint text;
  winner_count integer;
  caller_count integer;
begin
  if jsonb_typeof(p_players) <> 'array' or jsonb_array_length(p_players) < 2 then
    raise exception 'a game requires at least two players' using errcode = '22023';
  end if;
  if p_game_number is not null and p_game_number < 1 then
    raise exception 'game_number must be positive' using errcode = '22023';
  end if;

  select count(*) filter (where winner), count(*) filter (where called_cambio)
  into winner_count, caller_count
  from jsonb_to_recordset(p_players)
    as x(display_name text, seat integer, score integer, card_count integer, winner boolean, called_cambio boolean);
  if winner_count < 1 then
    raise exception 'a completed game requires at least one winner' using errcode = '22023';
  end if;
  if caller_count <> 1 then
    raise exception 'a completed game requires exactly one Cambio caller' using errcode = '22023';
  end if;

  fingerprint := encode(digest(convert_to(jsonb_build_object(
    'room', p_authority_room_id,
    'match', p_authority_match_id,
    'number', p_game_number,
    'caller', public.normalize_player_name(p_caller_name),
    'players', p_players
  )::text, 'utf8'), 'sha256'), 'hex');

  select id, completion_fingerprint into tracked_game_id, existing_fingerprint
  from public.games
  where authority_game_id = p_authority_game_id;
  if tracked_game_id is not null then
    if existing_fingerprint <> fingerprint then
      raise exception 'authority_game_id was already recorded with different results' using errcode = '23505';
    end if;
    return tracked_game_id;
  end if;

  if p_authority_match_id is not null then
    select id into strict tracked_match_id
    from public.matches
    where authority_match_id = p_authority_match_id;
  end if;
  caller_id := public.ensure_named_player(p_caller_name);

  insert into public.games (
    authority_game_id, authority_room_id, match_id, game_number,
    caller_player_id, started_at, completion_fingerprint
  ) values (
    p_authority_game_id, p_authority_room_id, tracked_match_id, p_game_number,
    caller_id, p_started_at, fingerprint
  ) returning id into tracked_game_id;

  for participant in
    select * from jsonb_to_recordset(p_players)
      as x(display_name text, seat integer, score integer, card_count integer, winner boolean, called_cambio boolean)
  loop
    participant_id := public.ensure_named_player(participant.display_name);
    if tracked_match_id is not null and not exists (
      select 1 from public.match_players
      where match_id = tracked_match_id and player_id = participant_id
    ) then
      raise exception 'game player is not a participant in the referenced match' using errcode = '23503';
    end if;
    if participant.called_cambio and participant_id <> caller_id then
      raise exception 'caller_name does not match the called_cambio player' using errcode = '22023';
    end if;
    insert into public.game_players (
      game_id, player_id, seat, final_score, final_card_count, is_winner, called_cambio
    ) values (
      tracked_game_id, participant_id, participant.seat, participant.score,
      participant.card_count, participant.winner, participant.called_cambio
    );
  end loop;

  return tracked_game_id;
end;
$$;

create or replace function public.change_match_best_of(
  p_authority_match_id text,
  p_sequence integer,
  p_best_of integer,
  p_changed_by_name text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  tracked_match public.matches%rowtype;
  changed_by_id uuid;
  existing_best_of integer;
begin
  if p_sequence < 1 or p_best_of < 1 then
    raise exception 'sequence and best_of must be positive' using errcode = '22023';
  end if;
  select * into strict tracked_match from public.matches
  where authority_match_id = p_authority_match_id for update;
  if tracked_match.status <> 'active' then
    raise exception 'best_of can only change while a match is active' using errcode = '55000';
  end if;
  if p_changed_by_name is not null then
    changed_by_id := public.ensure_named_player(p_changed_by_name);
    if not exists (
      select 1 from public.match_players
      where match_id = tracked_match.id and player_id = changed_by_id
    ) then
      raise exception 'format changes must be made by a match participant' using errcode = '42501';
    end if;
  end if;

  select best_of into existing_best_of from public.match_format_changes
  where match_id = tracked_match.id and sequence = p_sequence;
  if existing_best_of is not null then
    if existing_best_of <> p_best_of then
      raise exception 'format change sequence already has a different value' using errcode = '23505';
    end if;
    return;
  end if;

  insert into public.match_format_changes (match_id, sequence, best_of, changed_by_player_id)
  values (tracked_match.id, p_sequence, p_best_of, changed_by_id);
  update public.matches set current_best_of = p_best_of, revision = revision + 1
  where id = tracked_match.id;
end;
$$;

create or replace function public.offer_match_extension(
  p_authority_match_id text,
  p_sequence integer,
  p_proposed_best_of integer
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  tracked_match public.matches%rowtype;
  existing_best_of integer;
begin
  if p_sequence < 1 or p_proposed_best_of < 1 then
    raise exception 'sequence and proposed_best_of must be positive' using errcode = '22023';
  end if;
  select * into strict tracked_match from public.matches
  where authority_match_id = p_authority_match_id for update;
  if tracked_match.status = 'complete' then
    raise exception 'completed matches cannot be extended' using errcode = '55000';
  end if;

  select proposed_best_of into existing_best_of from public.match_extensions
  where match_id = tracked_match.id and sequence = p_sequence;
  if existing_best_of is not null then
    if existing_best_of <> p_proposed_best_of then
      raise exception 'extension sequence already has a different proposal' using errcode = '23505';
    end if;
    return;
  end if;

  insert into public.match_extensions (match_id, sequence, proposed_best_of)
  values (tracked_match.id, p_sequence, p_proposed_best_of);
  update public.matches set status = 'extension_pending', revision = revision + 1
  where id = tracked_match.id;
end;
$$;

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
    where match_id = tracked_match.id and player_id = voter_id
  ) then
    raise exception 'only match participants may vote' using errcode = '42501';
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

  select count(*) into participant_count from public.match_players where match_id = tracked_match.id;
  select count(*), coalesce(bool_and(accepted), false) into vote_count, all_accepted
  from public.match_extension_votes
  where match_id = tracked_match.id and extension_sequence = p_sequence;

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

create or replace function public.complete_tracked_match(
  p_authority_match_id text,
  p_winner_name text
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  tracked_match public.matches%rowtype;
  winner_id uuid;
  fingerprint text;
begin
  select * into strict tracked_match from public.matches
  where authority_match_id = p_authority_match_id for update;
  winner_id := public.ensure_named_player(p_winner_name);
  fingerprint := encode(digest(convert_to(jsonb_build_object(
    'match', p_authority_match_id,
    'winner', public.normalize_player_name(p_winner_name)
  )::text, 'utf8'), 'sha256'), 'hex');

  if tracked_match.status = 'complete' then
    if tracked_match.winner_player_id <> winner_id or tracked_match.completion_fingerprint <> fingerprint then
      raise exception 'match was already completed with a different result' using errcode = '23505';
    end if;
    return tracked_match.id;
  end if;
  if not exists (
    select 1 from public.match_players
    where match_id = tracked_match.id and player_id = winner_id
  ) then
    raise exception 'match winner must be a participant' using errcode = '23503';
  end if;

  update public.matches set
    status = 'complete', winner_player_id = winner_id, completed_at = now(),
    completion_fingerprint = fingerprint, revision = revision + 1
  where id = tracked_match.id;
  return tracked_match.id;
end;
$$;

revoke all on function public.ensure_named_player(text) from public, anon, authenticated;
revoke all on function public.start_tracked_match(text, text, integer, jsonb) from public, anon, authenticated;
revoke all on function public.record_completed_game(text, text, text, integer, text, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.change_match_best_of(text, integer, integer, text) from public, anon, authenticated;
revoke all on function public.offer_match_extension(text, integer, integer) from public, anon, authenticated;
revoke all on function public.vote_match_extension(text, integer, text, boolean) from public, anon, authenticated;
revoke all on function public.complete_tracked_match(text, text) from public, anon, authenticated;
grant execute on function public.ensure_named_player(text) to service_role;
grant execute on function public.start_tracked_match(text, text, integer, jsonb) to service_role;
grant execute on function public.record_completed_game(text, text, text, integer, text, jsonb, timestamptz) to service_role;
grant execute on function public.change_match_best_of(text, integer, integer, text) to service_role;
grant execute on function public.offer_match_extension(text, integer, integer) to service_role;
grant execute on function public.vote_match_extension(text, integer, text, boolean) to service_role;
grant execute on function public.complete_tracked_match(text, text) to service_role;
