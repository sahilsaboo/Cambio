/**
 * Authoritative round-flow state machine.
 *
 * The UI and realtime room server can both replay this module's commands. Card
 * contents and move legality live in the game engine; this module owns only
 * turn order, Cambio, final turns, caller protection, and public card counts.
 */

export type PlayerId = string

export type RoundPhase = 'playing' | 'final-turns' | 'ended'
export type TurnStage = 'start' | 'in-progress' | null

export interface PlayerRoundState {
  id: PlayerId
  cardCount: number
}

export interface RoundState {
  schemaVersion: 1
  roundId: string
  revision: number
  lastEventSequence: number
  players: readonly PlayerRoundState[]
  phase: RoundPhase
  currentPlayerId: PlayerId | null
  turnStage: TurnStage
  turnNumber: number
  callerId: PlayerId | null
  /** Ordered final-turn queue. The active player, when present, is first. */
  finalTurnsRemaining: readonly PlayerId[]
  /** A bounded deduplication window for safe command retries. */
  appliedCommandIds: readonly string[]
}

interface CommandEnvelope {
  commandId: string
  expectedRevision: number
}

export type RoundCommand =
  | (CommandEnvelope & { type: 'begin-turn'; actorId: PlayerId })
  | (CommandEnvelope & { type: 'end-turn'; actorId: PlayerId; skipNextPlayer?: boolean })
  | (CommandEnvelope & { type: 'call-cambio'; actorId: PlayerId })
  | (CommandEnvelope & { type: 'set-card-count'; playerId: PlayerId; cardCount: number })
  | (CommandEnvelope & { type: 'remove-player'; playerId: PlayerId })

interface EventEnvelope {
  roundId: string
  sequence: number
  revision: number
  causationId: string
}

export type RoundEvent =
  | (EventEnvelope & { type: 'turn-began'; playerId: PlayerId; turnNumber: number })
  | (EventEnvelope & { type: 'turn-ended'; playerId: PlayerId; turnNumber: number })
  | (EventEnvelope & { type: 'turn-skipped'; playerId: PlayerId; duringFinalTurns: boolean })
  | (EventEnvelope & { type: 'cambio-called'; callerId: PlayerId; automatic: boolean })
  | (EventEnvelope & { type: 'card-count-changed'; playerId: PlayerId; cardCount: number })
  | (EventEnvelope & { type: 'round-ended'; callerId: PlayerId })
  | (EventEnvelope & { type: 'player-removed'; playerId: PlayerId })

export type RoundErrorCode =
  | 'INVALID_ACTOR'
  | 'INVALID_CARD_COUNT'
  | 'INVALID_PHASE'
  | 'INVALID_TURN_STAGE'
  | 'NOT_CURRENT_PLAYER'
  | 'PLAYER_PROTECTED'
  | 'REVISION_CONFLICT'
  | 'TOO_FEW_PLAYERS'

export interface RoundError {
  code: RoundErrorCode
  message: string
}

export type RoundTransition =
  | { ok: true; state: RoundState; events: readonly RoundEvent[]; duplicate: boolean }
  | { ok: false; state: RoundState; error: RoundError }

type EventDraft =
  | { type: 'turn-began'; playerId: PlayerId; turnNumber: number }
  | { type: 'turn-ended'; playerId: PlayerId; turnNumber: number }
  | { type: 'turn-skipped'; playerId: PlayerId; duringFinalTurns: boolean }
  | { type: 'cambio-called'; callerId: PlayerId; automatic: boolean }
  | { type: 'card-count-changed'; playerId: PlayerId; cardCount: number }
  | { type: 'round-ended'; callerId: PlayerId }
  | { type: 'player-removed'; playerId: PlayerId }

const DEDUPLICATION_WINDOW = 128

export interface CreateRoundInput {
  roundId: string
  playerIds: readonly PlayerId[]
  startingPlayerId: PlayerId
  initialCardCounts: Readonly<Record<PlayerId, number>>
}

export function createRoundState(input: CreateRoundInput): RoundState {
  const uniquePlayers = new Set(input.playerIds)
  if (input.playerIds.length < 2 || uniquePlayers.size !== input.playerIds.length) {
    throw new Error('A round requires at least two uniquely identified players.')
  }
  if (!uniquePlayers.has(input.startingPlayerId)) {
    throw new Error('The starting player must be seated in the round.')
  }

  const players = input.playerIds.map((id) => {
    const cardCount = input.initialCardCounts[id]
    if (!Number.isInteger(cardCount) || cardCount < 0) {
      throw new Error(`Missing or invalid initial card count for player ${id}.`)
    }
    return { id, cardCount }
  })

  return {
    schemaVersion: 1,
    roundId: input.roundId,
    revision: 0,
    lastEventSequence: 0,
    players,
    phase: 'playing',
    currentPlayerId: input.startingPlayerId,
    turnStage: 'start',
    turnNumber: 1,
    callerId: null,
    finalTurnsRemaining: [],
    appliedCommandIds: [],
  }
}

export function applyRoundCommand(state: RoundState, command: RoundCommand): RoundTransition {
  if (state.appliedCommandIds.includes(command.commandId)) {
    return { ok: true, state, events: [], duplicate: true }
  }
  if (command.expectedRevision !== state.revision) {
    return failure(state, 'REVISION_CONFLICT', `Expected revision ${command.expectedRevision}, received ${state.revision}.`)
  }

  const reduced = reduceCommand(state, command)
  if (!reduced.ok) return reduced

  const revision = state.revision + 1
  const appliedCommandIds = [...state.appliedCommandIds, command.commandId].slice(-DEDUPLICATION_WINDOW)
  const events = reduced.drafts.map((draft, index) => ({
    ...draft,
    roundId: state.roundId,
    sequence: state.lastEventSequence + index + 1,
    revision,
    causationId: command.commandId,
  })) as RoundEvent[]

  return {
    ok: true,
    duplicate: false,
    events,
    state: {
      ...reduced.state,
      revision,
      lastEventSequence: state.lastEventSequence + events.length,
      appliedCommandIds,
    },
  }
}

export function canCallCambio(state: RoundState, playerId: PlayerId): boolean {
  return state.phase === 'playing' && state.currentPlayerId === playerId && state.turnStage === 'start'
}

export function isPlayerProtected(state: RoundState, playerId: PlayerId): boolean {
  return state.phase === 'final-turns' && state.callerId === playerId
}

export function canTargetPlayer(state: RoundState, playerId: PlayerId): boolean {
  return state.phase !== 'ended' && !isPlayerProtected(state, playerId)
}

export function canPlayerAct(state: RoundState, playerId: PlayerId): boolean {
  return state.phase !== 'ended' && state.currentPlayerId === playerId
}

function reduceCommand(
  state: RoundState,
  command: RoundCommand,
): { ok: true; state: RoundState; drafts: EventDraft[] } | { ok: false; state: RoundState; error: RoundError } {
  if (command.type === 'set-card-count') return setCardCount(state, command)
  if (command.type === 'remove-player') return removePlayer(state, command.playerId)
  if (state.phase === 'ended') return failure(state, 'INVALID_PHASE', 'The round has already ended.')
  if (!hasPlayer(state, command.actorId)) return failure(state, 'INVALID_ACTOR', 'The actor is not seated in this round.')
  if (state.currentPlayerId !== command.actorId) return failure(state, 'NOT_CURRENT_PLAYER', 'Only the current player may perform this action.')

  if (command.type === 'begin-turn') {
    if (state.turnStage !== 'start') return failure(state, 'INVALID_TURN_STAGE', 'This turn has already begun.')
    return {
      ok: true,
      state: { ...state, turnStage: 'in-progress' },
      drafts: [{ type: 'turn-began', playerId: command.actorId, turnNumber: state.turnNumber }],
    }
  }

  if (command.type === 'call-cambio') {
    if (!canCallCambio(state, command.actorId)) {
      return failure(state, 'INVALID_TURN_STAGE', 'Cambio may only be called at the beginning of a normal turn.')
    }
    return enterFinalTurns(state, command.actorId, false)
  }

  if (state.turnStage !== 'in-progress') {
    return failure(state, 'INVALID_TURN_STAGE', 'A turn must begin before it can end.')
  }

  const drafts: EventDraft[] = [{ type: 'turn-ended', playerId: command.actorId, turnNumber: state.turnNumber }]
  const advanced = state.phase === 'final-turns'
    ? advanceFinalTurn(state, Boolean(command.skipNextPlayer), drafts)
    : advanceNormalTurn(state, Boolean(command.skipNextPlayer), drafts)
  if (advanced.phase === 'playing') return settleAutomaticCambio(advanced, drafts)
  return { ok: true, state: advanced, drafts }
}

function setCardCount(
  state: RoundState,
  command: Extract<RoundCommand, { type: 'set-card-count' }>,
): { ok: true; state: RoundState; drafts: EventDraft[] } | { ok: false; state: RoundState; error: RoundError } {
  if (!hasPlayer(state, command.playerId)) return failure(state, 'INVALID_ACTOR', 'The player is not seated in this round.')
  if (!Number.isInteger(command.cardCount) || command.cardCount < 0) {
    return failure(state, 'INVALID_CARD_COUNT', 'Card counts must be non-negative integers.')
  }
  if (isPlayerProtected(state, command.playerId)) {
    return failure(state, 'PLAYER_PROTECTED', 'The Cambio caller is protected during final turns.')
  }
  if (state.phase === 'ended') return failure(state, 'INVALID_PHASE', 'The round has already ended.')

  const nextState: RoundState = {
    ...state,
    players: state.players.map((player) => player.id === command.playerId ? { ...player, cardCount: command.cardCount } : player),
  }
  const drafts: EventDraft[] = [{ type: 'card-count-changed', playerId: command.playerId, cardCount: command.cardCount }]
  if (nextState.phase === 'playing') return settleAutomaticCambio(nextState, drafts)
  return { ok: true, state: nextState, drafts }
}

/**
 * Removes a player mid-round (host decision for a disconnected player). Their
 * turn, if active, passes on as if it had ended. The protected Cambio caller
 * cannot be removed, and at least two players must remain.
 */
function removePlayer(
  state: RoundState,
  playerId: PlayerId,
): { ok: true; state: RoundState; drafts: EventDraft[] } | { ok: false; state: RoundState; error: RoundError } {
  if (!hasPlayer(state, playerId)) return failure(state, 'INVALID_ACTOR', 'The player is not seated in this round.')
  if (state.phase === 'ended') return failure(state, 'INVALID_PHASE', 'The round has already ended.')
  if (isPlayerProtected(state, playerId)) return failure(state, 'PLAYER_PROTECTED', 'The Cambio caller cannot be removed during final turns.')
  if (state.players.length <= 2) return failure(state, 'TOO_FEW_PLAYERS', 'At least two players must remain in the round.')

  const ids = state.players.map((player) => player.id)
  const removedIndex = ids.indexOf(playerId)
  const players = state.players.filter((player) => player.id !== playerId)
  const drafts: EventDraft[] = [{ type: 'player-removed', playerId }]
  const wasCurrent = state.currentPlayerId === playerId

  if (state.phase === 'final-turns') {
    const remaining = state.finalTurnsRemaining.filter((id) => id !== playerId)
    if (remaining.length === 0) {
      drafts.push({ type: 'round-ended', callerId: state.callerId as PlayerId })
      return { ok: true, drafts, state: { ...state, players, phase: 'ended', currentPlayerId: null, turnStage: null, finalTurnsRemaining: [] } }
    }
    const next: RoundState = wasCurrent
      ? { ...state, players, finalTurnsRemaining: remaining, currentPlayerId: remaining[0], turnStage: 'start', turnNumber: state.turnNumber + 1 }
      : { ...state, players, finalTurnsRemaining: remaining }
    return { ok: true, state: next, drafts }
  }

  if (!wasCurrent) return { ok: true, state: { ...state, players }, drafts }
  const nextPlayerId = ids[(removedIndex + 1) % ids.length]
  const next: RoundState = { ...state, players, currentPlayerId: nextPlayerId, turnStage: 'start', turnNumber: state.turnNumber + 1 }
  return settleAutomaticCambio(next, drafts)
}

function settleAutomaticCambio(
  state: RoundState,
  drafts: EventDraft[],
): { ok: true; state: RoundState; drafts: EventDraft[] } {
  if (state.phase !== 'playing' || state.turnStage !== 'start' || !state.currentPlayerId) {
    return { ok: true, state, drafts }
  }
  const current = state.players.find((player) => player.id === state.currentPlayerId)
  if (!current || current.cardCount !== 0) return { ok: true, state, drafts }

  const finalTurns = enterFinalTurns(state, current.id, true)
  return { ok: true, state: finalTurns.state, drafts: [...drafts, ...finalTurns.drafts] }
}

function enterFinalTurns(
  state: RoundState,
  callerId: PlayerId,
  automatic: boolean,
): { ok: true; state: RoundState; drafts: EventDraft[] } {
  const queue = playersClockwiseAfter(state, callerId)
  const drafts: EventDraft[] = [{ type: 'cambio-called', callerId, automatic }]
  if (queue.length === 0) {
    drafts.push({ type: 'round-ended', callerId })
    return {
      ok: true,
      drafts,
      state: { ...state, phase: 'ended', currentPlayerId: null, turnStage: null, callerId, finalTurnsRemaining: [] },
    }
  }
  return {
    ok: true,
    drafts,
    state: {
      ...state,
      phase: 'final-turns',
      callerId,
      finalTurnsRemaining: queue,
      currentPlayerId: queue[0],
      turnStage: 'start',
      turnNumber: state.turnNumber + 1,
    },
  }
}

function advanceNormalTurn(state: RoundState, skipNext: boolean, drafts: EventDraft[]): RoundState {
  const ids = state.players.map((player) => player.id)
  const currentIndex = ids.indexOf(state.currentPlayerId as PlayerId)
  if (skipNext) {
    drafts.push({ type: 'turn-skipped', playerId: ids[(currentIndex + 1) % ids.length], duringFinalTurns: false })
  }
  return {
    ...state,
    currentPlayerId: ids[(currentIndex + (skipNext ? 2 : 1)) % ids.length],
    turnStage: 'start',
    turnNumber: state.turnNumber + 1,
  }
}

function advanceFinalTurn(state: RoundState, skipNext: boolean, drafts: EventDraft[]): RoundState {
  const remaining = [...state.finalTurnsRemaining]
  if (remaining[0] === state.currentPlayerId) remaining.shift()
  if (skipNext && remaining.length > 0) {
    const skipped = remaining.shift() as PlayerId
    drafts.push({ type: 'turn-skipped', playerId: skipped, duringFinalTurns: true })
  }
  if (remaining.length === 0) {
    const callerId = state.callerId as PlayerId
    drafts.push({ type: 'round-ended', callerId })
    return { ...state, phase: 'ended', currentPlayerId: null, turnStage: null, finalTurnsRemaining: [] }
  }
  return {
    ...state,
    finalTurnsRemaining: remaining,
    currentPlayerId: remaining[0],
    turnStage: 'start',
    turnNumber: state.turnNumber + 1,
  }
}

function playersClockwiseAfter(state: RoundState, playerId: PlayerId): PlayerId[] {
  const ids = state.players.map((player) => player.id)
  const index = ids.indexOf(playerId)
  return [...ids.slice(index + 1), ...ids.slice(0, index)]
}

function hasPlayer(state: RoundState, playerId: PlayerId): boolean {
  return state.players.some((player) => player.id === playerId)
}

function failure(state: RoundState, code: RoundErrorCode, message: string): { ok: false; state: RoundState; error: RoundError } {
  return { ok: false, state, error: { code, message } }
}
