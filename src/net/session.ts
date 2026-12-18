/**
 * Remembers this device's name and per-room resume tokens in localStorage, so
 * a refresh or reconnect returns the player to the same seat.
 */

const NAME_KEY = 'cambio.playerName'
const SESSIONS_KEY = 'cambio.sessions'

export interface SavedSession {
  playerName: string
  resumeToken: string
}

function readSessions(): Record<string, SavedSession> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? '{}')
    return value && typeof value === 'object' ? value as Record<string, SavedSession> : {}
  } catch {
    return {}
  }
}

export function savedName(): string {
  return localStorage.getItem(NAME_KEY) ?? ''
}

export function saveName(name: string): void {
  localStorage.setItem(NAME_KEY, name)
}

export function savedSession(roomCode: string): SavedSession | null {
  return readSessions()[roomCode] ?? null
}

export function saveSession(roomCode: string, session: SavedSession): void {
  localStorage.setItem(SESSIONS_KEY, JSON.stringify({ ...readSessions(), [roomCode]: session }))
}

export function clearSession(roomCode: string): void {
  const sessions = readSessions()
  delete sessions[roomCode]
  localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions))
}
