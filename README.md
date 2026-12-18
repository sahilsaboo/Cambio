# Cambio

A responsive interface and authoritative multiplayer foundation for playing synchronous Cambio with friends.

The current game rules and unresolved decisions are maintained in [RULES.md](./RULES.md).

## Run locally

```bash
npm install
npm run dev            # app on http://localhost:5173
cd server && npm install && npm run dev   # realtime server on http://localhost:8787
npm test               # engine, room-rule, and database tests (Postgres runs in-process via PGlite)
```

The app talks to the realtime server at `VITE_REALTIME_URL` (default `http://localhost:8787`).

The production bundle is created with `npm run build`.

To show live rivalry records and the global leaderboard instead of preview data, copy `.env.example` to `.env.local` and add the public Supabase project URL and anon key after applying the migrations. The service-role key belongs only on the realtime server.

## Included in the prototype

- Live lobby on the realtime server: 4-letter room codes, join by code or invite link (`/room/ABCD`), ready-up, host settings, host removal, leave, and automatic rejoin after refresh
- Live multiplayer table for 2–6 players (seating tuned for 2–4): draw, swap, powers, matching races, gives and placements, Cambio, final turns, the Done window, and scored results with every hand revealed
- Host options when a player drops mid-game: skip this turn, skip until back, settle their cards, or remove them
- Best-of-X series with tiebreaks, host-proposed extensions, and unanimous extension votes
- End-of-game flow: series standings on the result screen, **Ready for next game**, an automatic deal 3 seconds after everyone is ready, and the series score in the table's top bar
- Tab alert: the page title flashes "Your turn" while it's your move (or you owe or must place a card) and the tab is in the background
- Results saved to Supabase from the realtime server through a retrying outbox; the stats screen reads the player's live head-to-head record
- Global top-10 leaderboard on the stats screen, ranked by game wins (then game win rate, then name) with series wins alongside; the viewer's row is highlighted
- Leaderboard and How to play links under the home page actions on phones, where the nav links are hidden
- Offline practice table (the original local prototype) linked from the home page
- Configurable even starting hand size (2–12, with 4/6/8/10 shortcuts)
- Pre-game peek disabled as a room rule
- Responsive interactive game table with stable two-row card positions
- Draw-from-deck, swap, discard, and call-Cambio interactions
- J skip, Q blind-swap, black-K look-and-swap, and red-K scoring rules
- Private 7/8 self-peeks and 9/10 opponent peeks
- Matching windows with own-card removal, opponent-card transfers, incorrect-match penalties, and player-chosen placement
- Layered three-card discard pile with the previous rank and suit always visible
- Shared round/Cambio state machine and complete scoring/series rules
- Cloudflare Durable Object room transport under `server/`
- Supabase game, match, and rivalry tracking under `supabase/`
- Personal and head-to-head win history interface

Lobby, gameplay, and series all run on the authoritative server; each browser renders only its own view of the table. Results are saved only when the realtime server has Supabase credentials, and the stats screen shows sample data, labeled as preview, until the browser has the public Supabase URL and anon key. With Supabase configured it shows loading placeholders until real data arrives and never falls back to sample data.

## Interface requirements

- The table layout adapts to the number of seated players (2 to 6). Optimize for 2 to 4 players, the most common case; 5 and 6 must work but may use a more compact layout.
- Proposed seating, with the local player always at the bottom:
  - 2 players: one opponent across the top.
  - 3 players: two opponents across the top, left and right.
  - 4 players: opponents left, top, and right.
  - 5 to 6 players: opponents in an arc across the top and sides with smaller cards.
- Matching needs a double tap on the same card (within 2 seconds) so a stray tap never costs a penalty card.
- The active player gets a gold ring on their avatar and cards; desktop shows the last four table events bottom-left (private peek results are never logged).
- Nothing on the table is fixed demo data in production: player names, hands, the discard pile, and the draw pile all come from the server.

## Recommended production architecture

- **Client:** this React/Vite app, deployed on Vercel at `cambio.sahilsaboo.com`
- **Realtime game server:** the Cloudflare Worker and SQLite-backed Durable Object in `server/`
- **Persistence:** the Supabase migrations in `supabase/`, using normalized display names rather than accounts
- **Reconnects:** event sequence numbers and a complete room snapshot on reconnect

The browser should never be trusted to shuffle, deal, validate a move, or calculate the final score in the production version.

## Confirmed house rules

- Powers activate only when the drawn card itself is immediately discarded, never when a replacement reveals a power card.
- Jack skips the next player.
- Queen optionally swaps two face-down cards belonging to two different players without revealing them.
- A black King privately reveals two cards belonging to different players, then optionally swaps them.
- Red Kings have no power and score −1.
- 7/8 privately reveals one of the acting player's cards; 9/10 privately reveals one opponent card.
- A failed attempt to match an opponent's card returns that card to its original position and gives the attempting player one new face-down penalty card.
- The receiving player chooses the fixed slot where a transferred or penalty card is placed.
- Cambio is called only at the start of a turn; all other players receive one final turn and the caller is protected.
- A zero-card player automatically calls Cambio when their next turn begins.
- Each round is one game. Best-of-X series can be changed between games and extended by unanimous agreement.

## Rules status

All rules are confirmed as of 2026-12-17, including deck count, player limits, first player, and disconnect handling. See [RULES.md](./RULES.md) for the full specification.

## Realtime server

See [`server/README.md`](./server/README.md) for local Cloudflare development, protocol details, and deployment.

## Tracking database

See [`supabase/README.md`](./supabase/README.md) for migrations, permissions, server-side writes, and browser rivalry queries.
