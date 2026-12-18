/**
 * WebSocket protocol shared by the browser client and the realtime server.
 *
 * The server never trusts identity or card data from a client: the acting
 * player comes from the authenticated socket, and actions only reference
 * positions (player + slot), never card faces.
 */

import type { CardRef, GameConfig, GameEvent, GameResult, Placement, PlayerId } from './engine/types'
import type { GameView } from './engine/view'
import type { HighCardDraw } from './engine/setup'
import type { SeriesStatus } from './engine/series'

export type RoomPhase = 'lobby' | 'playing' | 'round-ended'

export interface PublicPlayer {
  id: PlayerId
  name: string
  connected: boolean
  ready: boolean
  joinedAt: string
  /** Host chose to skip this disconnected player's turns until they return. */
  skipWhileAway: boolean
}

export interface RoomSnapshot {
  roomCode: string
  phase: RoomPhase
  hostPlayerId: PlayerId
  /** Clockwise seat order for the next or current game. */
  players: PublicPlayer[]
  settings: GameConfig
  /** Increments on every accepted change. */
  sequence: number
  gameNumber: number
  /** This viewer's view of the current or just-finished game. */
  game: GameView | null
  /** Shown before game 1 to explain who goes first. */
  firstPlayerDraw: HighCardDraw | null
  previousWinnerIds: PlayerId[]
  /** Best-of length the next new series will use. */
  bestOf: number
  series: SeriesView | null
  /** Names for every player seen in the room, including those who left. */
  names: Record<PlayerId, string>
  /** Result saving: off when the server has no database configured. */
  tracking: { enabled: boolean; pendingWrites: number }
  /** Server epoch ms when the next game deals automatically (everyone is ready); null when no countdown is running. */
  autoStartAt: number | null
}

/** How long a room waits once everyone is ready before dealing on its own. */
export const AUTO_START_DELAY_MS = 3000

export interface SeriesView {
  number: number
  bestOf: number
  targetWins: number
  status: SeriesStatus
  gamesPlayed: number
  /** Current players, in seat order. */
  standings: Array<{ playerId: PlayerId; wins: number }>
  leaderIds: PlayerId[]
  extension: { proposedBestOf: number | null; votes: Record<PlayerId, boolean> } | null
  winnerId: PlayerId | null
}

/** Actions a seated player may take. The server fills in the actor from the socket. */
export type PlayerAction =
  | { type: 'draw-deck' }
  | { type: 'take-discard' }
  | { type: 'swap-held'; slotId: string }
  | { type: 'discard-held' }
  | { type: 'call-cambio' }
  | { type: 'peek-own'; slotId: string }
  | { type: 'peek-opponent'; target: CardRef }
  | { type: 'queen-swap'; first: CardRef; second: CardRef }
  | { type: 'king-look'; first: CardRef; second: CardRef }
  | { type: 'king-decide'; swap: boolean }
  | { type: 'skip-power' }
  | { type: 'match'; windowId: number; target: CardRef }
  | { type: 'give-card'; slotId: string }
  | { type: 'place-card'; placement: Placement }
  | { type: 'mark-done' }

/** Host decisions about a disconnected player. */
export type HostDecision = 'forfeit-turn' | 'skip-while-away' | 'resolve-pending' | 'remove'

export type ClientCommand =
  | { type: 'sync'; commandId: string }
  | { type: 'heartbeat'; commandId: string }
  | { type: 'room.set-ready'; commandId: string; ready: boolean }
  | { type: 'room.update-settings'; commandId: string; settings: GameConfig }
  | { type: 'room.start-game'; commandId: string }
  /** Leave the room between games. Mid-game, just close the socket. */
  | { type: 'room.leave'; commandId: string }
  /** Host removes another player between games. */
  | { type: 'room.remove-player'; commandId: string; playerId: PlayerId }
  /** Host sets the best-of length between games. */
  | { type: 'series.set-best-of'; commandId: string; bestOf: number }
  /** Host proposes a longer series once someone reaches the target. */
  | { type: 'series.propose-extension'; commandId: string; bestOf: number }
  /** Host ends the series at the target instead of extending. */
  | { type: 'series.end'; commandId: string }
  | { type: 'series.vote'; commandId: string; accept: boolean }
  | { type: 'game.action'; commandId: string; action: PlayerAction }
  | { type: 'host.decide'; commandId: string; decision: HostDecision; playerId: PlayerId }

export type LobbyEvent =
  | { type: 'player-joined'; playerId: PlayerId; name: string }
  | { type: 'player-left'; playerId: PlayerId; removedByHost: boolean }
  | { type: 'player-ready'; playerId: PlayerId; ready: boolean }
  | { type: 'settings-changed'; settings: GameConfig }
  | { type: 'host-changed'; hostPlayerId: PlayerId }
  | { type: 'player-connection'; playerId: PlayerId; connected: boolean }
  | { type: 'host-decision'; decision: HostDecision; playerId: PlayerId }
  | { type: 'game-scored'; result: GameResult }
  | { type: 'series-update'; change: 'started' | 'best-of' | 'target-reached' | 'tiebreak' | 'proposed' | 'vote' | 'extended' | 'complete'; playerId?: PlayerId }

export type RoomEvent = GameEvent | (LobbyEvent & { audience: 'all' })

export type ServerMessage =
  | { type: 'session.ready'; playerId: PlayerId; clientId: string; snapshot: RoomSnapshot }
  /** Sent after every accepted change: what happened (filtered for this player) and the new state. */
  | { type: 'room.update'; sequence: number; events: RoomEvent[]; snapshot: RoomSnapshot }
  | { type: 'room.snapshot'; snapshot: RoomSnapshot }
  | { type: 'command.ack'; commandId: string; sequence: number }
  | { type: 'command.error'; commandId?: string; code: string; message: string; sequence: number }
  | { type: 'heartbeat'; at: string }

// ---------------------------------------------------------------------------
// Validation of untrusted client input

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64

function cardRef(value: unknown): CardRef | null {
  if (!isObject(value) || !isId(value.playerId) || !isId(value.slotId)) return null
  return { playerId: value.playerId, slotId: value.slotId }
}

function placement(value: unknown): Placement | null {
  if (!isObject(value)) return null
  if (isId(value.slotId)) return { slotId: value.slotId }
  if (value.newInRow === 0 || value.newInRow === 1) return { newInRow: value.newInRow }
  return null
}

/** Rebuilds an action from untrusted JSON, keeping only known fields. Returns null if malformed. */
export function parsePlayerAction(value: unknown): PlayerAction | null {
  if (!isObject(value) || typeof value.type !== 'string') return null
  switch (value.type) {
    case 'draw-deck':
    case 'take-discard':
    case 'discard-held':
    case 'call-cambio':
    case 'skip-power':
    case 'mark-done':
      return { type: value.type }
    case 'swap-held':
    case 'peek-own':
    case 'give-card':
      return isId(value.slotId) ? { type: value.type, slotId: value.slotId } : null
    case 'peek-opponent': {
      const target = cardRef(value.target)
      return target ? { type: 'peek-opponent', target } : null
    }
    case 'queen-swap':
    case 'king-look': {
      const first = cardRef(value.first)
      const second = cardRef(value.second)
      return first && second ? { type: value.type, first, second } : null
    }
    case 'king-decide':
      return typeof value.swap === 'boolean' ? { type: 'king-decide', swap: value.swap } : null
    case 'match': {
      const target = cardRef(value.target)
      return target && Number.isInteger(value.windowId) ? { type: 'match', windowId: value.windowId as number, target } : null
    }
    case 'place-card': {
      const parsed = placement(value.placement)
      return parsed ? { type: 'place-card', placement: parsed } : null
    }
    default:
      return null
  }
}

const HOST_DECISIONS: readonly HostDecision[] = ['forfeit-turn', 'skip-while-away', 'resolve-pending', 'remove']

/** Best-effort commandId from a message that failed validation, so the client can match the error to its request. */
export function extractCommandId(input: string): string | undefined {
  try {
    const value: unknown = JSON.parse(input)
    return isObject(value) && isId(value.commandId) ? value.commandId : undefined
  } catch {
    return undefined
  }
}

export function parseClientCommand(input: string): ClientCommand | null {
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch {
    return null
  }
  if (!isObject(value) || typeof value.type !== 'string' || !isId(value.commandId)) return null
  const commandId = value.commandId
  switch (value.type) {
    case 'sync':
    case 'heartbeat':
    case 'room.start-game':
    case 'room.leave':
      return { type: value.type, commandId }
    case 'room.remove-player':
      return isId(value.playerId) ? { type: 'room.remove-player', commandId, playerId: value.playerId } : null
    case 'series.set-best-of':
    case 'series.propose-extension':
      return Number.isInteger(value.bestOf) ? { type: value.type, commandId, bestOf: value.bestOf as number } : null
    case 'series.end':
      return { type: 'series.end', commandId }
    case 'series.vote':
      return typeof value.accept === 'boolean' ? { type: 'series.vote', commandId, accept: value.accept } : null
    case 'room.set-ready':
      return typeof value.ready === 'boolean' ? { type: 'room.set-ready', commandId, ready: value.ready } : null
    case 'room.update-settings': {
      const settings = value.settings
      if (!isObject(settings) || !Number.isInteger(settings.handSize) || !Number.isInteger(settings.deckCount)) return null
      return { type: 'room.update-settings', commandId, settings: { handSize: settings.handSize as number, deckCount: settings.deckCount as number } }
    }
    case 'game.action': {
      const action = parsePlayerAction(value.action)
      return action ? { type: 'game.action', commandId, action } : null
    }
    case 'host.decide':
      return HOST_DECISIONS.includes(value.decision as HostDecision) && isId(value.playerId)
        ? { type: 'host.decide', commandId, decision: value.decision as HostDecision, playerId: value.playerId }
        : null
    default:
      return null
  }
}
