import type { Env } from './types'

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json; charset=utf-8')
  return new Response(JSON.stringify(data), { ...init, headers })
}

export function errorResponse(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, { status })
}

export function normalizeRoomCode(input: string): string | null {
  const code = input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  return code.length >= 4 && code.length <= 12 ? code : null
}

export function normalizePlayerName(input: string): string | null {
  const name = input.trim().replace(/\s+/g, ' ')
  return name.length >= 1 && name.length <= 32 ? name : null
}

export function playerNameKey(name: string): string {
  return name.normalize('NFKC').toLocaleLowerCase('en-US')
}

export function createRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('')
}

export function randomToken(): string {
  return crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '')
}

export function allowedOrigins(env: Env): Set<string> {
  return new Set(env.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean))
}

export function withCors(response: Response, request: Request, env: Env): Response {
  const origin = request.headers.get('origin')
  const headers = new Headers(response.headers)
  if (origin && allowedOrigins(env).has(origin)) {
    headers.set('access-control-allow-origin', origin)
    headers.set('vary', 'Origin')
  }
  headers.set('access-control-allow-methods', 'GET,POST,OPTIONS')
  headers.set('access-control-allow-headers', 'content-type')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

export function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get('origin')
  return !origin || allowedOrigins(env).has(origin)
}
