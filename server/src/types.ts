import type { PublicMatchingWindow, RoomEvent, RoomPhase } from './protocol'

export interface Env {
  ROOMS: DurableObjectNamespace
  ALLOWED_ORIGINS: string
}

export type StoredPlayer = {
  id: string
  name: string
  normalizedName: string
  ready: boolean
  joinedAt: string
  resumeToken: string
}

export type SocketTicket = {
  token: string
  playerId: string
  expiresAt: number
}

export type StoredRoom = {
  roomCode: string
  phase: RoomPhase
  hostPlayerId: string
  players: StoredPlayer[]
  sequence: number
  events: RoomEvent[]
  processedCommandIds: string[]
  tickets: SocketTicket[]
  matchingWindow: PublicMatchingWindow | null
  game: unknown | null
}

export type SocketAttachment = {
  playerId: string
  clientId: string
}

export type JoinResponse = {
  roomCode: string
  playerId: string
  playerName: string
  resumeToken: string
  socketTicket: string
  socketTicketExpiresAt: string
}
