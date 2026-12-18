import type { GameConfig, GameState, PlayerId } from '../../shared/engine/types'
import type { HighCardDraw } from '../../shared/engine/setup'
import type { RoomPhase } from '../../shared/protocol'

export interface Env {
  ROOMS: DurableObjectNamespace
  ALLOWED_ORIGINS: string
}

export type StoredPlayer = {
  id: PlayerId
  name: string
  normalizedName: string
  ready: boolean
  joinedAt: string
  resumeToken: string
  skipWhileAway: boolean
}

export type SocketTicket = {
  token: string
  playerId: PlayerId
  expiresAt: number
}

/** Everything the Durable Object persists. `game` holds secret card data and is never sent as-is. */
export type StoredRoom = {
  schemaVersion: 2
  roomCode: string
  phase: RoomPhase
  hostPlayerId: PlayerId
  /** Join order, which is also clockwise seat order. */
  players: StoredPlayer[]
  settings: GameConfig
  sequence: number
  processedCommandIds: string[]
  tickets: SocketTicket[]
  game: GameState | null
  gameNumber: number
  previousWinnerIds: PlayerId[]
  firstPlayerDraw: HighCardDraw | null
  /** Epoch ms of the last change. Idle rooms with nobody connected can be replaced by a new room. */
  lastActivityAt: number
}

export type SocketAttachment = {
  playerId: PlayerId
  clientId: string
}

export type JoinResponse = {
  roomCode: string
  playerId: PlayerId
  playerName: string
  resumeToken: string
  socketTicket: string
  socketTicketExpiresAt: string
}
