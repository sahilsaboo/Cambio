/**
 * Plain helpers for the live table: seat positions, event messages, and the
 * prompt that tells the local player what they can do right now.
 */

import type { Card } from '../../shared/engine/cards'
import type { CardRef, PlayerId } from '../../shared/engine/types'
import type { GameView } from '../../shared/engine/view'
import type { RoomEvent } from '../../shared/protocol'

export interface Reveal {
  card: Card
  kind: 'peek' | 'match'
}

export const revealKey = (ref: CardRef) => `${ref.playerId}:${ref.slotId}`

export type SeatPosition = 'left' | 'top-left' | 'top' | 'top-right' | 'right'

/**
 * Opponent positions, clockwise from the local player at the bottom: the next
 * player sits to your left. Tuned for 2–4 players; 5–6 use a compact arc.
 */
export function seatPositions(opponentCount: number): SeatPosition[] {
  switch (opponentCount) {
    case 1: return ['top']
    case 2: return ['top-left', 'top-right']
    case 3: return ['left', 'top', 'right']
    case 4: return ['left', 'top-left', 'top-right', 'right']
    default: return ['left', 'top-left', 'top', 'top-right', 'right']
  }
}

/**
 * How an opponent's board is turned on your screen, so every card keeps one
 * spot on the shared table. Players across from you are turned 180°; players
 * on your left or right are turned a quarter so their top row faces the center.
 */
export type BoardOrientation = 'across' | 'left' | 'right'

export function orientationFor(position: SeatPosition): BoardOrientation {
  if (position === 'left') return 'left'
  if (position === 'right') return 'right'
  return 'across'
}

export interface BoardLayout {
  /** Grid size as displayed. */
  columns: number
  rows: number
  /** 1-based grid cell for one of the owner's positions. */
  cell: (slot: { row: 0 | 1; column: number }) => { gridRow: number; gridColumn: number }
}

/**
 * Maps the owner's two-row board (row 0 is their top row) onto your view.
 * Example: across the table, their top-left card appears at your bottom-right.
 */
export function boardLayout(orientation: BoardOrientation, ownerColumns: number): BoardLayout {
  const columns = Math.max(1, ownerColumns)
  if (orientation === 'across') {
    return { columns, rows: 2, cell: ({ row, column }) => ({ gridRow: 2 - row, gridColumn: columns - column }) }
  }
  if (orientation === 'left') {
    // Facing right: their top row is nearest the center (right), their first column at the top.
    return { columns: 2, rows: columns, cell: ({ row, column }) => ({ gridRow: column + 1, gridColumn: 2 - row }) }
  }
  // Facing left: their top row is nearest the center (left), their first column at the bottom.
  return { columns: 2, rows: columns, cell: ({ row, column }) => ({ gridRow: columns - column, gridColumn: row + 1 }) }
}

/** Seats in clockwise order starting with the player after `viewerId`. */
export function opponentsInOrder(seatOrder: readonly PlayerId[], viewerId: PlayerId): PlayerId[] {
  const index = seatOrder.indexOf(viewerId)
  if (index < 0) return [...seatOrder]
  return [...seatOrder.slice(index + 1), ...seatOrder.slice(0, index)]
}

export const cardName = (card: Pick<Card, 'value' | 'suit'>) => `${card.value}${card.suit}`

const POWER_LABELS: Record<string, string> = {
  'own-peek': 'peek at own card',
  'opponent-peek': 'peek at another player’s card',
  skip: 'skip the next player',
  queen: 'blind swap',
  'black-king': 'look & swap',
}

export type NameOf = (id: PlayerId) => string

/** "you" / "Mia" for subjects; "your" / "Mia’s" for owners. */
function namers(nameOf: NameOf, viewerId: PlayerId) {
  const who = (id: PlayerId) => (id === viewerId ? 'You' : nameOf(id))
  const whose = (id: PlayerId) => (id === viewerId ? 'your' : `${nameOf(id)}’s`)
  return { who, whose }
}

/** One short line per event, or null for events not worth announcing. */
export function describeEvent(event: RoomEvent, nameOf: NameOf, viewerId: PlayerId): string | null {
  const { who, whose } = namers(nameOf, viewerId)
  switch (event.type) {
    case 'game-started': return `Game on. ${who(event.startingPlayerId)} ${event.startingPlayerId === viewerId ? 'go' : 'goes'} first.`
    case 'turn-skipped': return `${who(event.playerId)} ${event.playerId === viewerId ? 'are' : 'is'} skipped`
    case 'card-drawn': return `${who(event.playerId)} drew from the deck`
    case 'deck-reshuffled': return 'Discards reshuffled into a new draw pile'
    case 'card-swapped': return `${who(event.playerId)} swapped a card and discarded ${cardName(event.discarded)}`
    case 'card-discarded':
      return `${who(event.playerId)} discarded ${cardName(event.card)}${event.power ? ` · ${POWER_LABELS[event.power]}` : ''}`
    case 'card-peeked':
      return event.target.playerId === event.playerId
        ? `${who(event.playerId)} peeked at ${event.playerId === viewerId ? 'your' : 'their'} own card`
        : `${who(event.playerId)} peeked at ${whose(event.target.playerId)} card`
    case 'peek-result': return `Only you can see ${cardName(event.card)}. Remember it.`
    case 'queen-swapped': return `${who(event.playerId)} blind-swapped ${whose(event.first.playerId)} and ${whose(event.second.playerId)} cards`
    case 'king-selected': return `${who(event.playerId)} ${event.playerId === viewerId ? 'are' : 'is'} looking at ${whose(event.first.playerId)} and ${whose(event.second.playerId)} cards`
    case 'king-resolved': return `${who(event.playerId)} ${event.swapped ? 'swapped them' : 'left them in place'}`
    case 'power-skipped': return `${who(event.playerId)} skipped the power`
    case 'power-selection-reset': return 'A selected card was matched away. Choose two cards again.'
    case 'match-attempted':
      return event.correct
        ? `${who(event.playerId)} matched ${whose(event.target.playerId)} ${cardName(event.card)}`
        : `${who(event.playerId)} guessed ${whose(event.target.playerId)} card: ${cardName(event.card)}. Penalty card!`
    case 'give-required': return `${who(event.giverId)} owe${event.giverId === viewerId ? '' : 's'} ${event.recipientId === viewerId ? 'you' : nameOf(event.recipientId)} a card`
    case 'card-given': return `${who(event.giverId)} gave ${event.recipientId === viewerId ? 'you' : nameOf(event.recipientId)} a card`
    case 'give-cancelled': return null
    case 'cambio-called': return event.automatic ? `${who(event.callerId)} ran out of cards. Cambio!` : `${who(event.callerId)} called Cambio!`
    case 'final-turns-ended': return 'Final turns are over. Last chance to match, then tap Done.'
    case 'player-done': return null
    case 'turn-forfeited': return `${who(event.playerId)} ${event.playerId === viewerId ? 'were' : 'was'} skipped by the host`
    case 'pending-resolved-by-host': return `The host settled ${whose(event.playerId)} cards`
    case 'player-removed': return `${nameOf(event.playerId)} was removed from the game`
    case 'player-connection': return event.playerId === viewerId ? null : `${nameOf(event.playerId)} ${event.connected ? 'is back' : 'went offline'}`
    case 'host-changed': return `${who(event.hostPlayerId)} ${event.hostPlayerId === viewerId ? 'are' : 'is'} now the host`
    case 'round-scored': return 'Game over'
    case 'series-update':
      switch (event.change) {
        case 'started': return 'A new series begins'
        case 'target-reached': return event.playerId ? `${who(event.playerId)} reached the series target` : 'Someone reached the series target'
        case 'tiebreak': return 'Series tiebreak! The next outright win among the leaders decides it.'
        case 'proposed': return 'The host proposed extending the series. Vote in the room.'
        case 'extended': return 'Everyone agreed: the series goes on'
        case 'complete': return event.playerId ? `${who(event.playerId)} won the series` : 'The series is over'
        default: return null
      }
    default: return null
  }
}

/** Events kept out of the activity log: private card faces must not outlive their reveal. */
export function belongsInLog(event: RoomEvent): boolean {
  return event.type !== 'peek-result' && event.type !== 'king-result' && event.type !== 'held-card'
}

/** Board positions an event changes, so stale reveals there can be cleared. */
export function slotsTouched(event: RoomEvent): CardRef[] {
  switch (event.type) {
    case 'card-swapped': return [{ playerId: event.playerId, slotId: event.slotId }]
    case 'queen-swapped': return [event.first, event.second]
    case 'king-resolved': return event.swapped ? [event.first, event.second] : []
    case 'card-given': return [{ playerId: event.giverId, slotId: event.slotId }]
    case 'card-placed': return [{ playerId: event.playerId, slotId: event.slotId }]
    case 'match-attempted': return event.correct ? [event.target] : []
    default: return []
  }
}

/** What the local player should do now, or what they are waiting on. */
export function promptFor(view: GameView, viewerId: PlayerId, nameOf: NameOf): string {
  const me = view.players.find((player) => player.id === viewerId)
  const current = view.currentPlayerId
  const myTurn = current === viewerId
  const waitingGive = view.pendingGives[0]
  const waitingPlacement = view.players.find((player) => player.pendingCardCount > 0)

  if (view.pendingGives.some((give) => give.giverId === viewerId)) return 'Choose one of your cards to give away'
  if (me && me.pendingCardCount > 0) return 'Place your received card'

  if (view.phase === 'done-window') {
    if (view.callerId === viewerId) return 'You called Cambio. Waiting for everyone to finish matching.'
    if (me?.done) return 'Waiting for the others to tap Done'
    return view.matchingWindow ? `Last chance to match ${view.matchingWindow.rank}s (double-tap a card), then tap Done` : 'Tap Done to reveal the scores'
  }
  if (myTurn && view.turnStage === 'awaiting-draw') {
    if (waitingGive) return `Waiting for ${nameOf(waitingGive.giverId)} to give a card`
    if (waitingPlacement) return `Waiting for ${nameOf(waitingPlacement.id)} to place a card`
    if (view.drawPileCount === 0 && view.discardPile.length < 2) return 'Nothing left to draw: call Cambio'
    return view.phase === 'final-turns' ? 'Your final turn: draw a card' : 'Your turn: draw or call Cambio'
  }
  if (myTurn && view.turnStage === 'holding') return 'Tap one of your cards to swap, or tap the drawn card to discard it'
  if (myTurn && view.turnStage === 'power') return 'Use the power or skip it'
  if (view.matchingWindow && view.callerId !== viewerId) return `Match open on ${view.matchingWindow.rank}s: double-tap a card you think matches`
  if (current) return `${nameOf(current)}’s ${view.phase === 'final-turns' ? 'final ' : ''}turn`
  return 'Waiting…'
}
