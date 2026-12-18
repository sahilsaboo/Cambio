/**
 * Data shapes for the authoritative card engine.
 *
 * `GameState` is the server's full, secret state (every card face). It must
 * never be sent to a browser directly; use `viewFor` to build what one player
 * is allowed to see.
 */

import type { Card, CardValue, PowerType } from './cards'
import type { PlayerId, RoundState } from './round'
import type { RoundScoreResult } from './scoring'

export type { PlayerId }

export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 6
export const MIN_HAND_SIZE = 2
export const MAX_HAND_SIZE = 12
export const MAX_DECKS = 4
export const MIN_DRAW_PILE_AFTER_DEAL = 10

export interface GameConfig {
  handSize: number
  deckCount: number
}

/** A fixed card position. Removing a card leaves `card: null`; positions never shift. */
export interface Slot {
  id: string
  row: 0 | 1
  column: number
  card: Card | null
}

export interface PlayerState {
  id: PlayerId
  slots: Slot[]
  /** Counter for new slot IDs so a new position never reuses an old ID. */
  nextSlotNumber: number
  /** Penalty or transferred cards the player has received but not yet placed. They count toward the score. */
  pendingCards: Card[]
  /** Tapped Done during the end-of-round matching window. */
  done: boolean
}

export interface CardRef {
  playerId: PlayerId
  slotId: string
}

export interface HeldCard {
  card: Card
  source: 'deck' | 'discard'
}

export type ActivePower =
  | { type: 'own-peek' }
  | { type: 'opponent-peek' }
  | { type: 'queen' }
  | { type: 'black-king'; selection: Array<CardRef & { cardId: string }> | null }

export interface MatchingWindow {
  id: number
  rank: CardValue
}

/** A correct match on an opponent's card: the giver owes the recipient one face-down card. */
export interface PendingGive {
  giverId: PlayerId
  recipientId: PlayerId
}

export interface GameResult {
  score: RoundScoreResult
  /** Every remaining card, revealed once the round is scored. */
  hands: Record<PlayerId, Card[]>
  /** Removed players lose the game and are not in `score`. */
  removedPlayerIds: PlayerId[]
  /** Each removed player's hand when they were removed, for recording their loss. */
  removedHands: Record<PlayerId, Card[]>
}

export interface GameState {
  schemaVersion: 1
  gameId: string
  config: GameConfig
  /** Seated players in clockwise order. Removed players are taken out. */
  seatOrder: PlayerId[]
  players: Record<PlayerId, PlayerState>
  /** Index 0 is the top of the face-down draw pile. */
  drawPile: Card[]
  /** The last element is the face-up top of the discard pile. */
  discardPile: Card[]
  /** Turn order, Cambio, and final turns. */
  round: RoundState
  /** The current player's in-progress turn. */
  turn: { held: HeldCard | null; power: ActivePower | null }
  matchingWindow: MatchingWindow | null
  nextWindowId: number
  pendingGives: PendingGive[]
  removedPlayerIds: PlayerId[]
  removedHands: Record<PlayerId, Card[]>
  result: GameResult | null
  /** Increments on every accepted command. */
  revision: number
}

export type GamePhase = 'playing' | 'final-turns' | 'done-window' | 'ended'

export type Placement = { slotId: string } | { newInRow: 0 | 1 }

export type GameCommand =
  | { type: 'draw-deck'; actorId: PlayerId }
  | { type: 'take-discard'; actorId: PlayerId }
  | { type: 'swap-held'; actorId: PlayerId; slotId: string }
  | { type: 'discard-held'; actorId: PlayerId }
  | { type: 'call-cambio'; actorId: PlayerId }
  | { type: 'peek-own'; actorId: PlayerId; slotId: string }
  | { type: 'peek-opponent'; actorId: PlayerId; target: CardRef }
  | { type: 'queen-swap'; actorId: PlayerId; first: CardRef; second: CardRef }
  | { type: 'king-look'; actorId: PlayerId; first: CardRef; second: CardRef }
  | { type: 'king-decide'; actorId: PlayerId; swap: boolean }
  | { type: 'skip-power'; actorId: PlayerId }
  | { type: 'match'; actorId: PlayerId; windowId: number; target: CardRef }
  | { type: 'give-card'; actorId: PlayerId; slotId: string }
  | { type: 'place-card'; actorId: PlayerId; placement: Placement }
  | { type: 'mark-done'; actorId: PlayerId }
  /** Host decision for a disconnected current player: end their turn without acting. */
  | { type: 'host-forfeit-turn'; playerId: PlayerId }
  /**
   * Host decision for a disconnected player who is holding up the table:
   * places their received cards in open positions and gives a random board
   * card to anyone they owe.
   */
  | { type: 'host-resolve-pending'; playerId: PlayerId }
  /** Host decision for a disconnected player: remove them from this game. */
  | { type: 'host-remove-player'; playerId: PlayerId }

export type GameErrorCode =
  | 'GAME_OVER'
  | 'INVALID_PHASE'
  | 'NOT_A_PLAYER'
  | 'NOT_YOUR_TURN'
  | 'INVALID_STAGE'
  | 'INVALID_TARGET'
  | 'TARGET_PROTECTED'
  | 'MUST_PLACE_CARDS'
  | 'MUST_GIVE_CARD'
  | 'WAITING_FOR_GIVE'
  | 'WAITING_FOR_PLACEMENT'
  | 'NOTHING_PENDING'
  | 'MUST_SWAP'
  | 'NO_CARDS_TO_DRAW'
  | 'MATCH_WINDOW_CLOSED'
  | 'CALLER_FROZEN'
  | 'ALREADY_DONE'
  | 'TOO_FEW_PLAYERS'

export interface GameError {
  code: GameErrorCode
  message: string
}

/**
 * Events describe what happened. `audience: 'all'` events are safe to
 * broadcast; any other audience is a single player ID and must only be sent
 * to that player's socket.
 */
export type GameEventBody =
  | { type: 'game-started'; seatOrder: PlayerId[]; startingPlayerId: PlayerId; handSize: number; deckCount: number; startingDiscard: Card }
  | { type: 'turn-started'; playerId: PlayerId; turnNumber: number }
  | { type: 'turn-skipped'; playerId: PlayerId }
  | { type: 'card-drawn'; playerId: PlayerId; source: 'deck' | 'discard'; card?: Card }
  | { type: 'held-card'; card: Card }
  | { type: 'deck-reshuffled'; drawPileCount: number }
  | { type: 'card-swapped'; playerId: PlayerId; slotId: string; discarded: Card }
  | { type: 'card-discarded'; playerId: PlayerId; card: Card; power: PowerType | null }
  | { type: 'matching-opened'; windowId: number; rank: CardValue }
  | { type: 'matching-closed'; windowId: number }
  | { type: 'card-peeked'; playerId: PlayerId; target: CardRef }
  | { type: 'peek-result'; target: CardRef; card: Card }
  | { type: 'queen-swapped'; playerId: PlayerId; first: CardRef; second: CardRef }
  | { type: 'king-selected'; playerId: PlayerId; first: CardRef; second: CardRef }
  | { type: 'king-result'; cards: Array<CardRef & { card: Card }> }
  | { type: 'king-resolved'; playerId: PlayerId; swapped: boolean; first: CardRef; second: CardRef }
  | { type: 'power-skipped'; playerId: PlayerId }
  | { type: 'power-selection-reset'; playerId: PlayerId }
  | { type: 'match-attempted'; playerId: PlayerId; target: CardRef; card: Card; correct: boolean }
  | { type: 'penalty-dealt'; playerId: PlayerId }
  | { type: 'give-required'; giverId: PlayerId; recipientId: PlayerId }
  | { type: 'card-given'; giverId: PlayerId; slotId: string; recipientId: PlayerId }
  | { type: 'give-cancelled'; giverId: PlayerId; recipientId: PlayerId }
  | { type: 'card-placed'; playerId: PlayerId; slotId: string; row: 0 | 1; column: number; newPosition: boolean }
  | { type: 'cambio-called'; callerId: PlayerId; automatic: boolean }
  | { type: 'final-turns-ended'; callerId: PlayerId }
  | { type: 'player-done'; playerId: PlayerId }
  | { type: 'turn-forfeited'; playerId: PlayerId }
  | { type: 'pending-resolved-by-host'; playerId: PlayerId }
  | { type: 'player-removed'; playerId: PlayerId }
  | { type: 'round-scored'; result: GameResult }

export type GameEvent = GameEventBody & { audience: 'all' | PlayerId }

export type GameTransition =
  | { ok: true; state: GameState; events: GameEvent[] }
  | { ok: false; error: GameError }
