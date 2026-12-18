import { expect } from 'vitest'
import { createSeededRng, type Card, type CardSuit, type CardValue } from '../cards'
import { applyGameCommand } from '../reducer'
import { createGame } from '../setup'
import type { GameCommand, GameErrorCode, GameEvent, GameState } from '../types'

const SUITS: Record<string, CardSuit> = { S: '♠', H: '♥', D: '♦', C: '♣' }
let cardCounter = 0

/** `card('10H')` → 10 of hearts with a unique test ID. */
export function card(spec: string): Card {
  const value = spec.slice(0, -1) as CardValue
  const suit = SUITS[spec.slice(-1)]
  if (!suit) throw new Error(`Bad card spec ${spec}`)
  cardCounter += 1
  return { id: `t${cardCounter}-${spec}`, value, suit }
}

export interface ScenarioInput {
  /** Hands in seat order; every hand must have the same even length. */
  hands: Record<string, string[]>
  /** Top of the draw pile first. Defaults to ten low filler cards. */
  draw?: string[]
  /** Bottom first; the last entry is the face-up top card. Defaults to empty, as at the start of a game. */
  discard?: string[]
  start?: string
}

/** Builds a game with exact, known cards so each rule can be tested deterministically. */
export function scenario(input: ScenarioInput): GameState {
  const playerIds = Object.keys(input.hands)
  const handSize = input.hands[playerIds[0]].length
  const { state } = createGame(
    { gameId: 'test-game', playerIds, startingPlayerId: input.start ?? playerIds[0], config: { handSize, deckCount: 4 } },
    createSeededRng(1),
  )
  for (const id of playerIds) {
    input.hands[id].forEach((spec, index) => { state.players[id].slots[index].card = card(spec) })
  }
  state.drawPile = (input.draw ?? ['2C', '3C', '4C', '2D', '3D', '4D', '2H', '3H', '4H', '6C']).map(card)
  state.discardPile = (input.discard ?? []).map(card)
  return state
}

export const rng = createSeededRng(42)

/** Applies commands that must succeed; returns the final state and all events. */
export function run(state: GameState, ...commands: GameCommand[]): { state: GameState; events: GameEvent[] } {
  let current = state
  const events: GameEvent[] = []
  for (const command of commands) {
    const result = applyGameCommand(current, command, rng)
    if (!result.ok) throw new Error(`${command.type} failed: ${result.error.code} ${result.error.message}`)
    current = result.state
    events.push(...result.events)
  }
  return { state: current, events }
}

export function expectRejected(state: GameState, command: GameCommand, code: GameErrorCode): void {
  const result = applyGameCommand(state, command, rng)
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.error.code).toBe(code)
}

export function slotCard(state: GameState, playerId: string, slotId: string): string | null {
  const found = state.players[playerId].slots.find((slot) => slot.id === slotId)?.card
  return found ? `${found.value}${found.suit}` : null
}

export function topDiscard(state: GameState): string {
  const top = state.discardPile[state.discardPile.length - 1]
  return `${top.value}${top.suit}`
}

export function windowId(state: GameState): number {
  if (!state.matchingWindow) throw new Error('No matching window is open')
  return state.matchingWindow.id
}
