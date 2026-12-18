/** Base URL of the realtime server. `wrangler dev` serves on port 8787 by default. */
export const REALTIME_URL = (import.meta.env.VITE_REALTIME_URL as string | undefined)?.replace(/\/$/, '') ?? 'http://localhost:8787'

export const REALTIME_WS_URL = REALTIME_URL.replace(/^http/, 'ws')

/** Public URL players open to join a room. */
export function inviteUrl(roomCode: string): string {
  return `${window.location.origin}/room/${roomCode}`
}

/** Reads a room code from a `/room/ABCD` path, or null. */
export function roomCodeFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/room\/([A-Za-z]{4})\/?$/)
  return match ? match[1].toUpperCase() : null
}
