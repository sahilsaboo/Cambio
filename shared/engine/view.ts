/**
 * Per-player projection of the secret game state.
 *
 * This is the only shape that should leave the server. Face-down cards are
 * reported as present or empty, never by identity, until the round is scored.
 * Peek results are delivered once as private events, not stored here: in
 * Cambio, remembering what you saw is part of the game.
 */

import type { Card, CardValue } from './cards'
import { cardCount, gamePhase, isProtected } from './reducer'
import type { CardRef, GamePhase, GameResult, GameState, PendingGive, PlayerId } from './types'

export interface SlotView {
  id: string
  row: 0 | 1
  column: number
  hasCard: boolean
}

export interface PlayerView {
  id: PlayerId
  slots: SlotView[]
  pendingCardCount: number
  cardCount: number
  done: boolean
  protected: boolean
}

export type TurnStageView = 'awaiting-draw' | 'holding' | 'power' | null

export interface GameView {
  gameId: string
  /** null for a spectator-safe public view (e.g. server logs or snapshots). */
  viewerId: PlayerId | null
  revision: number
  phase: GamePhase
  seatOrder: PlayerId[]
  currentPlayerId: PlayerId | null
  turnStage: TurnStageView
  turnNumber: number
  callerId: PlayerId | null
  finalTurnsRemaining: PlayerId[]
  players: PlayerView[]
  drawPileCount: number
  /** Face-up and public; the last element is the top. */
  discardPile: Card[]
  /** `card` is visible to the holder, or to everyone if it came from the discard pile. */
  held: { playerId: PlayerId; source: 'deck' | 'discard'; card: Card | null } | null
  power: {
    playerId: PlayerId
    type: 'own-peek' | 'opponent-peek' | 'queen' | 'black-king'
    selection: CardRef[] | null
    /** Black-King cards, shown only to the acting player while they decide. */
    revealed: Array<CardRef & { card: Card }> | null
  } | null
  matchingWindow: { id: number; rank: CardValue } | null
  pendingGives: PendingGive[]
  removedPlayerIds: PlayerId[]
  result: GameResult | null
}

export function viewFor(state: GameState, viewerId: PlayerId | null): GameView {
  const { round, turn } = state
  const currentPlayerId = round.currentPlayerId
  const isViewerTurn = viewerId !== null && viewerId === currentPlayerId

  let turnStage: TurnStageView = null
  if (currentPlayerId && round.phase !== 'ended') {
    turnStage = turn.power ? 'power' : turn.held ? 'holding' : round.turnStage === 'start' ? 'awaiting-draw' : null
  }

  let power: GameView['power'] = null
  if (turn.power && currentPlayerId) {
    const selection = turn.power.type === 'black-king' && turn.power.selection
      ? turn.power.selection.map(({ playerId, slotId }) => ({ playerId, slotId }))
      : null
    const revealed = selection && isViewerTurn
      ? selection.map((ref) => ({ ...ref, card: state.players[ref.playerId].slots.find((slot) => slot.id === ref.slotId)?.card as Card }))
      : null
    power = { playerId: currentPlayerId, type: turn.power.type, selection, revealed }
  }

  return {
    gameId: state.gameId,
    viewerId,
    revision: state.revision,
    phase: gamePhase(state),
    seatOrder: [...state.seatOrder],
    currentPlayerId,
    turnStage,
    turnNumber: round.turnNumber,
    callerId: round.callerId,
    finalTurnsRemaining: [...round.finalTurnsRemaining],
    players: state.seatOrder.map((id) => {
      const player = state.players[id]
      return {
        id,
        slots: player.slots.map(({ id: slotId, row, column, card }) => ({ id: slotId, row, column, hasCard: card !== null })),
        pendingCardCount: player.pendingCards.length,
        cardCount: cardCount(state, id),
        done: player.done || (round.phase === 'ended' && round.callerId === id),
        protected: isProtected(state, id),
      }
    }),
    drawPileCount: state.drawPile.length,
    discardPile: [...state.discardPile],
    held: turn.held && currentPlayerId
      ? {
          playerId: currentPlayerId,
          source: turn.held.source,
          card: isViewerTurn || turn.held.source === 'discard' ? turn.held.card : null,
        }
      : null,
    power,
    matchingWindow: state.matchingWindow ? { ...state.matchingWindow } : null,
    pendingGives: state.pendingGives.map((give) => ({ ...give })),
    removedPlayerIds: [...state.removedPlayerIds],
    result: state.result,
  }
}

/** Events a given player may receive: public ones plus those addressed to them. */
export function eventsFor<T extends { audience: string }>(events: readonly T[], viewerId: PlayerId | null): T[] {
  return events.filter((event) => event.audience === 'all' || event.audience === viewerId)
}
