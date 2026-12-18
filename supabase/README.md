# Supabase tracking

Supabase stores an append-only record of completed games and completed match series. The authoritative room server owns every mutation; browsers can only call the aggregate rivalry-summary RPC.

## Data model

- `players` gives a normalized, case-insensitive identity to a display name. `" Sahil  Saboo "` and `"sahil saboo"` are the same identity.
- `games` and `game_players` are the immutable ledger for one completed round. Multiple winners are supported.
- `matches` and `match_players` represent a best-of-X series.
- `match_format_changes` preserves every host change to X instead of overwriting history.
- `match_extensions` and `match_extension_votes` preserve the unanimous extension decision.
- `rivalry_totals` derives directional game and match records for every pair of participants. It supports multiplayer games without incrementing mutable counters.

The realtime server must reject two connected players with the same normalized name in one room. The database deliberately treats the same normalized name in different rooms as the same person; without accounts this is convenient, but it is not secure identity verification.

## Tests

`npm test` applies every migration to an in-process Postgres (PGlite) with Supabase's roles, then exercises the functions, permissions, and rivalry views (`supabase/tests`). The server's series tests also replay real room activity into it. No Docker is needed.

## Apply migrations

Migration `005_global_leaderboard.sql` is new: production already has 001–004, so run 005 once in the Supabase dashboard's SQL Editor (paste the file and run it) before deploying a client that shows the global leaderboard. Until it is applied, the Top players panel shows "Couldn’t load stats" while head-to-head keeps working.

To set up a fresh project, link it and apply the migrations in order:

```bash
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
```

For local development:

```bash
supabase start
supabase db reset
```

## Permissions

Row-level security is enabled on every tracking table. `anon` and `authenticated` receive no direct table access and cannot execute mutation functions. Only `service_role` can create names, matches, results, format changes, extension offers/votes, or match completions.

The public operations are:

```sql
select * from public.get_rivalry_summary('Sahil');
select * from public.get_leaderboard(10);
select * from public.get_player_totals('Sahil');
```

`get_rivalry_summary` returns aggregate records and opponent display names, not game rows, UUIDs, scores, rooms, or card data. Because names are not private credentials, anyone who knows a name can read that name's aggregate record.

`get_leaderboard(p_limit integer default 10)` (migration 005) returns the top players as `display_name, games_played, game_wins, matches_played, match_wins`. The same privacy stance applies, with one difference: it lists names without the caller knowing them first, so the top players' display names are publicly enumerable. To bound that, the limit is clamped server-side to 1–50 (null means 10).

- `games_played`: the player's rows in `game_players`. `game_wins`: those with `is_winner` (a shared win counts for each winner).
- `matches_played`: the player's `match_players` rows in completed matches, including players who left mid-series (the same rule as `rivalry_totals`). `match_wins`: completed matches whose `winner_player_id` is the player.
- Players appear once they have a recorded game or a completed match.
- Ranking: game wins, then game win rate (wins ÷ games played), then case-insensitive name.

`get_player_totals(p_player_name text)` (also migration 005) returns exactly one row, `games_played, game_wins, matches_played, match_wins`, with the same definitions (zeros for an unknown name). The stats screen's summary cards use it because summing `get_rivalry_summary` rows counts a multiplayer game once per opponent. Both functions read the internal `player_totals` view, which, like `rivalry_totals`, is not readable by `anon` or `authenticated`.

Never put `SUPABASE_SERVICE_ROLE_KEY` in Vite variables or browser code. Configure it only as a secret on the Cloudflare Worker and call the mutation RPCs from the authoritative room.

## Server write flow

All calls below use the service-role client. Client command IDs/room IDs should become stable authority IDs so retries are safe.

1. Start a series with `start_tracked_match`.
2. After each authoritative round is scored, call `record_completed_game`.
3. Between games, call `change_match_best_of` when the host changes X.
4. At the target, call `offer_match_extension`, then record each participant's immutable decision through `vote_match_extension`.
5. If the series ends, call `complete_tracked_match`.
6. When players join between games, call `add_match_player`; when they leave, call `leave_match_player` (migration 004). Only current participants vote, and a departure can complete a unanimous extension.

The realtime server makes all of these calls itself (see `server/README.md`).

`record_completed_game` and `complete_tracked_match` fingerprint their payloads. Retrying the same authority ID and result returns the original row; retrying that ID with different results fails.

### Example: start a match

```json
POST /rest/v1/rpc/start_tracked_match
{
  "p_authority_match_id": "match_01J...",
  "p_authority_room_id": "room_MINT-FOX",
  "p_best_of": 3,
  "p_players": [
    { "display_name": "Sahil", "seat": 0 },
    { "display_name": "Mia", "seat": 1 }
  ]
}
```

### Example: complete a game

```json
POST /rest/v1/rpc/record_completed_game
{
  "p_authority_game_id": "game_01J...",
  "p_authority_room_id": "room_MINT-FOX",
  "p_authority_match_id": "match_01J...",
  "p_game_number": 1,
  "p_caller_name": "Sahil",
  "p_started_at": "2026-12-17T23:00:00Z",
  "p_players": [
    { "display_name": "Sahil", "seat": 0, "score": 4, "card_count": 2, "winner": true, "called_cambio": true },
    { "display_name": "Mia", "seat": 1, "score": 8, "card_count": 3, "winner": false, "called_cambio": false }
  ]
}
```

The JSON field names in `p_players` are part of the server contract. Scores may be negative because red Kings score −1.

## Browser read helper

[`src/data/rivalry.ts`](../src/data/rivalry.ts) and [`src/data/leaderboard.ts`](../src/data/leaderboard.ts) provide dependency-free, typed `fetchRivalrySummary`, `fetchLeaderboard`, and `fetchPlayerTotals` helpers for the stats screen. They need only the project URL and public anon (or `sb_publishable_`) key.

## Privacy and limitations

- Names are identifiers, not authenticated identities. A player can impersonate another name unless the group coordinates names socially.
- Aggregate rivalry records are public by name, and the top 50 players' names and totals are publicly listable through `get_leaderboard`. Raw scores and room participation remain server-only.
- If stronger privacy or identity becomes necessary, add authentication and map auth users to `players` without rewriting the game ledger.
