import type { GameConfig, GameState, PlayerId } from '../../shared/engine/types'
import type { HighCardDraw } from '../../shared/engine/setup'
import type { SeriesState } from '../../shared/engine/series'
import type { TrackingCall } from './tracking'
import type { RoomPhase } from '../../shared/protocol'

export interface Env {
  ROOMS: DurableObjectNamespace
  ALLOWED_ORIGINS: string
  /** Optional. When both are set, finished games and series are saved to Supabase. */
  SUPABASE_URL?: string
  SUPABASE_SERVICE_ROLE_KEY?: string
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
  schemaVersion: 3
  roomCode: string
  /** Random per room instance; keeps database IDs unique if a room code is reused later. */
  instanceId: string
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
  /** Every player name seen in this room, so departed players still have names in results. */
  names: Record<PlayerId, string>
  /** Best-of length for the next new series. */
  bestOf: number
  series: SeriesState | null
  /** Whether the current series has been created in the database yet. */
  seriesTracked: boolean
  gameStartedAt: string | null
  trackingEnabled: boolean
  /** Database calls waiting to be delivered, oldest first. */
  outbox: TrackingCall[]
  outboxCounter: number
  /** Epoch ms when the next game deals automatically because everyone is ready; null when no countdown is running. */
  autoStartAt: number | null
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
