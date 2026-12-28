import { pingDatabase } from './keepalive'
import { CambioRoom } from './room'
import type { Env } from './types'
import { createRoomCode, errorResponse, json, normalizeRoomCode, originAllowed, withCors } from './utils'

export { CambioRoom }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') return withCors(new Response(null, { status: 204 }), request, env)
    if (!originAllowed(request, env)) return errorResponse(403, 'ORIGIN_NOT_ALLOWED', 'This origin is not allowed to connect.')

    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/health') {
      return withCors(json({ ok: true, service: 'cambio-realtime' }), request, env)
    }

    if (request.method === 'POST' && url.pathname === '/api/rooms') {
      const body = await readJson(request)
      // 160,000 possible codes; retry on the rare collision with an active room.
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const roomCode = createRoomCode()
        const response = await roomStub(env, roomCode).fetch('https://room/create', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ roomCode, playerName: body.playerName }),
        })
        if (response.status !== 409) return withCors(response, request, env)
      }
      return withCors(errorResponse(503, 'NO_ROOM_CODE', 'Could not find a free room code. Try again.'), request, env)
    }

    const match = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9-]+)\/(join|socket|snapshot)$/)
    if (!match) return withCors(errorResponse(404, 'NOT_FOUND', 'Route not found.'), request, env)
    const roomCode = normalizeRoomCode(match[1])
    if (!roomCode) return withCors(errorResponse(400, 'INVALID_ROOM_CODE', 'Room code is invalid.'), request, env)
    const action = match[2]
    const stub = roomStub(env, roomCode)

    if (request.method === 'POST' && action === 'join') {
      const response = await stub.fetch('https://room/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: await request.text(),
      })
      return withCors(response, request, env)
    }

    if (request.method === 'GET' && action === 'snapshot') {
      const response = await stub.fetch('https://room/snapshot')
      return withCors(response, request, env)
    }

    if (request.method === 'GET' && action === 'socket') {
      const internalUrl = new URL('https://room/socket')
      internalUrl.search = url.search
      return stub.fetch(internalUrl.toString(), { method: 'GET', headers: request.headers })
    }

    return withCors(errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.'), request, env)
  },

  /** Cron trigger from wrangler.toml: keeps the Supabase project active. */
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await pingDatabase(env)
  },
} satisfies ExportedHandler<Env>

function roomStub(env: Env, roomCode: string): DurableObjectStub {
  return env.ROOMS.get(env.ROOMS.idFromName(roomCode))
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await request.json()
    return value && typeof value === 'object' ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}
