export type RoomPhase = 'lobby' | 'playing' | 'round-ended'

export type PublicPlayer = {
  id: string
  name: string
  connected: boolean
  ready: boolean
  joinedAt: string
}

export type PublicRoomSnapshot = {
  roomCode: string
  phase: RoomPhase
  hostPlayerId: string
  players: PublicPlayer[]
  latestSequence: number
  matchingWindow: PublicMatchingWindow | null
  game: unknown | null
}

export type PublicMatchingWindow = {
  sequence: number
  rank: string
  openedAtSequence: number
  claimedTargets: string[]
}

export type RoomEvent = {
  sequence: number
  type: string
  at: string
  actorPlayerId?: string
  payload: unknown
}

export type ClientCommand =
  | { type: 'sync'; commandId: string; afterSequence: number }
  | { type: 'heartbeat'; commandId: string }
  | { type: 'room.set-ready'; commandId: string; ready: boolean }
  | { type: 'game.action'; commandId: string; expectedSequence: number; action: unknown }
  | {
      type: 'match.claim'
      commandId: string
      expectedSequence: number
      matchingWindowSequence: number
      targetPlayerId: string
      targetSlotId: string
    }
  | {
      type: 'private.reveal.request'
      commandId: string
      expectedSequence: number
      reason: 'own-peek' | 'opponent-peek' | 'black-king'
      targets: Array<{ playerId: string; slotId: string }>
    }

export type ServerMessage =
  | { type: 'session.ready'; playerId: string; clientId: string; snapshot: PublicRoomSnapshot }
  | { type: 'room.snapshot'; snapshot: PublicRoomSnapshot }
  | { type: 'room.events'; events: RoomEvent[]; latestSequence: number }
  | { type: 'room.event'; event: RoomEvent }
  | { type: 'command.ack'; commandId: string; latestSequence: number }
  | { type: 'command.error'; commandId?: string; code: CommandErrorCode; message: string; latestSequence: number }
  | { type: 'private.reveal'; commandId: string; cards: Array<{ playerId: string; slotId: string; rank: string; suit: string }> }
  | { type: 'heartbeat'; at: string }

export type CommandErrorCode =
  | 'BAD_MESSAGE'
  | 'NOT_A_PLAYER'
  | 'STALE_STATE'
  | 'INVALID_ACTION'
  | 'MATCH_WINDOW_CLOSED'
  | 'MATCH_ALREADY_CLAIMED'
  | 'RULES_ENGINE_NOT_READY'
  | 'INTERNAL_ERROR'

export function parseClientCommand(input: string): ClientCommand | null {
  try {
    const value: unknown = JSON.parse(input)
    if (!value || typeof value !== 'object') return null
    const candidate = value as Record<string, unknown>
    if (typeof candidate.type !== 'string' || typeof candidate.commandId !== 'string' || candidate.commandId.length < 1) return null
    return value as ClientCommand
  } catch {
    return null
  }
}
