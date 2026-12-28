# Cambio realtime server

Cloudflare Worker + Durable Objects transport for synchronous Cambio rooms. Each room code maps to one SQLite-backed Durable Object, giving commands a single serialized authority for turn validation and matching races.

The frontend can remain on Vercel. Completed game, series, and rivalry records belong in Supabase; this service owns only live room state.

## Local development

```bash
cd server
npm install
npm run dev
```

Wrangler uses local Durable Object persistence automatically. The default allowed origins are `http://localhost:5173` and `https://cambio.sahilsaboo.com`; edit `ALLOWED_ORIGINS` in `wrangler.toml` for additional preview domains.

Validation:

```bash
npm run typecheck
npm run build
```

Deploy with `npm run deploy` after authenticating Wrangler.

## HTTP lifecycle

### Create a room

```http
POST /api/rooms
Content-Type: application/json

{"playerName":"Sahil"}
```

The server picks a random 4-letter code from consonants only (`BCDFGHJKLMNPQRSTVWXZ`, 160,000 codes), so codes never spell words. It retries on collision, and a room idle for 12 hours with nobody connected can be replaced. The response includes a stable local `resumeToken` and a single-use, 60-second `socketTicket`.

### Join or resume

```http
POST /api/rooms/BKQZ/join
Content-Type: application/json

{"playerName":"Mia","resumeToken":"optional token from localStorage"}
```

Identity is intentionally name-based, not authenticated. A name already in the room can only be reclaimed without its resume token while its owner is disconnected (for example, rejoining from a new device). Names are not a security boundary.

### Connect

```text
wss://<worker>/api/rooms/BKQZ/socket?ticket=<single-use-ticket>&clientId=<uuid>
```

On connection the server sends `session.ready` with a complete public snapshot. Store the `resumeToken` locally, never in the URL. Only the short-lived socket ticket appears in the WebSocket URL.

## Command protocol

Message types live in [`shared/protocol.ts`](../shared/protocol.ts), shared with the browser. Every client command includes a unique `commandId`:

```json
{ "type": "game.action", "commandId": "01K...", "action": { "type": "match", "windowId": 8, "target": { "playerId": "...", "slotId": "s2" } } }
```

| Command | Who | Purpose |
| --- | --- | --- |
| `room.set-ready` | any player | Ready up between games |
| `room.update-settings` | host | Hand size and deck count, between games |
| `room.start-game` | host | Needs 2–6 players, all connected and ready. The room also deals by itself 3 seconds after this becomes possible |
| `room.leave` | any player | Leave between games; the host role passes on if needed |
| `room.remove-player` | host | Remove another player between games; their socket closes with code 4001 |
| `game.action` | any player | Draw, swap, powers, match, give, place, Cambio, Done |
| `host.decide` | host | `forfeit-turn`, `skip-while-away`, `resolve-pending`, or `remove` a disconnected player |
| `sync` / `heartbeat` | any player | Fresh snapshot / keepalive |

- The acting player always comes from the authenticated socket. Actions are rebuilt from known fields only, so a client cannot name another actor or send card faces.
- After every accepted change, each socket receives `room.update` with the events it may see and its own snapshot. Clients render from the snapshot and use events for animations and toasts.
- Processed command IDs are kept in a bounded receipt cache, so retries are acknowledged without being re-applied. Errors echo the `commandId`, even for malformed messages.
- `sync` returns a full snapshot. Reconnecting clients should sync after every socket open.

## Rules and serialization

- `src/room-core.ts` holds the room rules (lobby, start, host decisions, disconnect automation) as pure functions with unit tests. `src/room.ts` is the Durable Object: sockets, persistence, and fan-out.
- Card rules come from the shared engine in `../shared/engine`. The server is the only place that shuffles, deals, validates moves, resolves matches, and scores.
- All messages and connection changes run through one per-room queue, so simultaneous match attempts are applied one at a time. The first valid claim wins; a later claim on the same card finds it gone.
- Disconnected players are handled automatically where the rules allow it: they count as Done in the end-of-round window, the host role passes to the next connected player clockwise, and players set to `skip-while-away` have their turns forfeited and pending cards resolved until they reconnect.

## Auto-deal

When every player is connected and ready and the host's start would succeed, `room-core.ts` sets `autoStartAt` (now + 3 seconds) on the stored room and in every snapshot, so clients can show a countdown. Readying up again keeps a running countdown. Un-readying, leaving, disconnecting, or a join cancels it; a settings or best-of change restarts it. A manual host start clears it.

When it is due, `runAutoStart` clears `autoStartAt` and runs the normal `room.start-game` path as the host, so every start check runs again. It returns early if nothing is due, so an early, stale, or repeated alarm never deals twice.

## Durable Object alarm

A Durable Object has a single alarm, shared by two jobs: auto-deal and outbox delivery (below). After every change the alarm is pointed at the earlier of `autoStartAt` and the first outbox call's due time. On wake, `alarm()` deals the game if the countdown is due (inside the command queue), then delivers any due outbox calls, then re-arms for whatever is next. A leftover alarm for a cancelled countdown wakes, finds nothing due, and re-arms.

## Result tracking

`src/tracking.ts` turns series and game events into calls to the database functions in `supabase/migrations`. Room logic appends them to an outbox stored with the room; the Durable Object's alarm (shared with auto-deal) delivers them in order, outside the command queue, so games never wait on the database.

- Retries back off from 5 seconds to an hour, up to 10 attempts. Bad requests (4xx) are logged and dropped, since retrying cannot fix them.
- IDs are `<ROOM>-<instance>-s<series>` and `<ROOM>-<instance>-g<game>`. The random instance part keeps a reused room code from colliding, and the database functions are idempotent on these IDs.
- Both key formats work: legacy `service_role` JWTs are also sent as a bearer token; newer `sb_secret_` keys go only in the `apikey` header.

## Supabase keepalive

Supabase pauses free projects after 7 days of low database activity. A cron trigger in `wrangler.toml` runs `src/keepalive.ts` every 4 hours, which makes one read-only `get_leaderboard` call with the Worker's existing Supabase secrets. Failed runs show as errors in the Worker's logs and cron history in the Cloudflare dashboard. It cannot wake a project that is already paused; resume that from the Supabase dashboard.

To test it locally, run `npx wrangler dev --test-scheduled` and open `http://localhost:8787/__scheduled`.

## Private information

The stored game state contains every card face and is never sent directly. Each socket gets `viewFor(game, playerId)`, which reports face-down positions only as occupied or empty. Private events (a drawn card, a peek result, black-King cards) are delivered only to the acting player and are not persisted.

## Production notes

- Configure the production frontend and preview URLs in `ALLOWED_ORIGINS`.
- Keep the rules reducer deterministic and free of network I/O.
- Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as Worker secrets (`npx wrangler secret put ...`) to save results. Without them, rooms run normally and nothing is saved.
- The command receipt cache is bounded to 512 entries. Persistent match history belongs in Supabase.
- Reconnect after every socket close and issue `sync`.
