/**
 * Card primitives, decks, randomness, and card powers.
 *
 * Randomness is always injected as an `Rng` so the server can use a secure
 * source while tests replay a fixed seed and get identical shuffles.
 */

import type { CardSuit, CardValue } from './scoring'

export type { CardSuit, CardValue }

export interface Card {
  /** Unique across every deck in the game, e.g. `d1-QH`. Never shown to clients for hidden cards. */
  id: string
  value: CardValue
  suit: CardSuit
}

/** Returns a float in [0, 1), like Math.random. */
export type Rng = () => number

export const SUITS: readonly CardSuit[] = ['♠', '♥', '♦', '♣']
export const VALUES: readonly CardValue[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']
export const DECK_SIZE = 52

const SUIT_CODES: Readonly<Record<CardSuit, string>> = { '♠': 'S', '♥': 'H', '♦': 'D', '♣': 'C' }

export function buildDecks(deckCount: number): Card[] {
  const cards: Card[] = []
  for (let deck = 0; deck < deckCount; deck += 1) {
    for (const suit of SUITS) {
      for (const value of VALUES) cards.push({ id: `d${deck}-${value}${SUIT_CODES[suit]}`, value, suit })
    }
  }
  return cards
}

/** Fisher-Yates shuffle. Returns a new array and leaves the input untouched. */
export function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const result = [...items]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(rng() * (index + 1))
    ;[result[index], result[swapIndex]] = [result[swapIndex], result[index]]
  }
  return result
}

/** Deterministic seeded generator (mulberry32) for tests and replays. */
export function createSeededRng(seed: number): Rng {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Cryptographically secure generator for the authoritative server. */
export function createCryptoRng(): Rng {
  const buffer = new Uint32Array(1)
  return () => {
    crypto.getRandomValues(buffer)
    return buffer[0] / 4294967296
  }
}

export function isRed(card: Pick<Card, 'suit'>): boolean {
  return card.suit === '♥' || card.suit === '♦'
}

export type PowerType = 'own-peek' | 'opponent-peek' | 'skip' | 'queen' | 'black-king'

/** The power a card grants when drawn from the deck and immediately discarded. */
export function powerOf(card: Pick<Card, 'value' | 'suit'>): PowerType | null {
  switch (card.value) {
    case '7':
    case '8':
      return 'own-peek'
    case '9':
    case '10':
      return 'opponent-peek'
    case 'J':
      return 'skip'
    case 'Q':
      return 'queen'
    case 'K':
      return isRed(card) ? null : 'black-king'
    default:
      return null
  }
}

/** Rank used only for the high-card draw: Ace high, suits ignored. */
export function highCardRank(card: Pick<Card, 'value'>): number {
  if (card.value === 'A') return 14
  if (card.value === 'K') return 13
  if (card.value === 'Q') return 12
  if (card.value === 'J') return 11
  return Number(card.value)
}
