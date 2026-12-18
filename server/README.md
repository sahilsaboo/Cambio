# Cambio realtime server

Cloudflare Worker + Durable Objects transport for synchronous Cambio rooms. Each room code maps to one SQLite-backed Durable Object, giving commands a single serialized authority for turn validation and matching races.

The frontend can remain on Vercel. Completed game, series, and rivalry records belong in Supabase; this service owns only live room state and a bounded reconnect event log.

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

An optional `roomCode` may be supplied. The response includes a stable local `resumeToken` and a single-use, 60-second `socketTicket`.

### Join or resume

```http
POST /api/rooms/MINTFOX/join
Content-Type: application/json

{"playerName":"Mia","resumeToken":"optional token from localStorage"}
```

Identity is intentionally name-based, not authenticated. A resume token prevents accidental collisions on devices that already have one, but names are not a security boundary.

### Connect

```text
wss://<worker>/api/rooms/MINTFOX/socket?ticket=<single-use-ticket>&clientId=<uuid>
```

On connection the server sends `session.ready` with a complete public snapshot. Store the `resumeToken` locally, never in the URL. Only the short-lived socket ticket appears in the WebSocket URL.

## Command protocol

Every client command includes a unique `commandId`. State-changing commands also include the last observed `expectedSequence`:

```json
{
  "type": "room.set-ready",
  "commandId": "01K...",
  "ready": true
}
```

```json
{
  "type": "match.claim",
  "commandId": "01K...",
  "expectedSequence": 42,
  "matchingWindowSequence": 8,
  "targetPlayerId": "...",
  "targetSlotId": "top-2"
}
```

- Processed command IDs are retained in a bounded receipt cache, so retries are idempotent.
- Public state changes receive monotonically increasing sequence numbers.
- `sync` with `afterSequence` replays the bounded event log, or sends a full snapshot when the client is too far behind.
- Stale commands are rejected with `STALE_STATE`; the client must sync before retrying.
- WebSockets use Cloudflare's hibernation API. Socket attachments retain the player/client association across object eviction.

## Atomic matching

All messages enter one per-room promise queue. `match.claim` checks the explicit matching-window sequence and target reservation before calling the authoritative rules adapter. The adapter and target reservation complete inside that same serialized operation, so two simultaneous claims cannot both win.

`src/game-engine-adapter.ts` currently rejects gameplay with `RULES_ENGINE_NOT_READY`. The rules engine now lives in `../shared/engine` (`applyGameCommand`, `viewFor`, `eventsFor`); wire it into these functions before enabling real games:

- `applyGameAction`
- `applyMatchClaim`
- `resolvePrivateReveal`

This fail-closed boundary is intentional: the transport must never accept client-supplied card identities or treat the browser as the rules authority.

## Private information

Public events and snapshots must contain only information every player may see. A validated 7/8, 9/10, or black-King reveal returns `private.reveal` only on the acting player's socket. Those card identities are neither persisted in the public event log nor broadcast to the room.

## Production notes

- Configure the production frontend and preview URLs in `ALLOWED_ORIGINS`.
- Keep the rules reducer deterministic and free of network I/O.
- Submit a completed result to Supabase from a server-side trusted integration, using a unique game ID for idempotency.
- The in-object event and command logs are bounded to 512 entries. Persistent match history belongs in Supabase.
- Reconnect after every socket close and issue `sync` using the last applied sequence.
