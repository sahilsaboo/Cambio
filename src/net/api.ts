import { REALTIME_URL } from './config'

export interface JoinResponse {
  roomCode: string
  playerId: string
  playerName: string
  resumeToken: string
  socketTicket: string
  socketTicketExpiresAt: string
}

export class ApiError extends Error {
  constructor(public code: string, message: string) {
    super(message)
  }
}

async function post(path: string, body: unknown): Promise<JoinResponse> {
  let response: Response
  try {
    response = await fetch(`${REALTIME_URL}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new ApiError('NETWORK', 'Could not reach the Cambio server. Check your connection and try again.')
  }
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = (data as { error?: { code?: string; message?: string } } | null)?.error
    throw new ApiError(error?.code ?? 'HTTP_ERROR', error?.message ?? `Request failed (${response.status}).`)
  }
  return data as JoinResponse
}

export function createRoom(playerName: string): Promise<JoinResponse> {
  return post('/api/rooms', { playerName })
}

export function joinRoom(roomCode: string, playerName: string, resumeToken?: string): Promise<JoinResponse> {
  return post(`/api/rooms/${encodeURIComponent(roomCode)}/join`, { playerName, ...(resumeToken ? { resumeToken } : {}) })
}
