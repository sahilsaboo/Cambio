import { describe, expect, it } from 'vitest'
import { buildDecks, createSeededRng, highCardRank, powerOf, shuffle } from '../cards'
import { chooseStartingPlayer, createGame, drawPileAfterDeal, highCardDraw, minimumDeckCount, validateGameConfig } from '../setup'

describe('cards', () => {
  it('builds unique cards across multiple decks', () => {
    const cards = buildDecks(2)
    expect(cards).toHaveLength(104)
    expect(new Set(cards.map((card) => card.id)).size).toBe(104)
  })

  it('shuffles deterministically for a seed without losing cards', () => {
    const deck = buildDecks(1)
    const first = shuffle(deck, createSeededRng(7))
    expect(shuffle(deck, createSeededRng(7))).toEqual(first)
    expect(first).not.toEqual(deck)
    expect([...first].sort((a, b) => a.id.localeCompare(b.id))).toEqual([...deck].sort((a, b) => a.id.localeCompare(b.id)))
  })

  it('assigns powers only to the confirmed ranks', () => {
    expect(powerOf({ value: '7', suit: '♥' })).toBe('own-peek')
    expect(powerOf({ value: '8', suit: '♠' })).toBe('own-peek')
    expect(powerOf({ value: '9', suit: '♥' })).toBe('opponent-peek')
    expect(powerOf({ value: '10', suit: '♣' })).toBe('opponent-peek')
    expect(powerOf({ value: 'J', suit: '♦' })).toBe('skip')
    expect(powerOf({ value: 'Q', suit: '♦' })).toBe('queen')
    expect(powerOf({ value: 'K', suit: '♠' })).toBe('black-king')
    expect(powerOf({ value: 'K', suit: '♣' })).toBe('black-king')
    expect(powerOf({ value: 'K', suit: '♥' })).toBeNull()
    expect(powerOf({ value: '6', suit: '♥' })).toBeNull()
    expect(powerOf({ value: 'A', suit: '♥' })).toBeNull()
  })
})

describe('game config', () => {
  it('enforces player count, even hand size, and deck count', () => {
    expect(validateGameConfig(1, { handSize: 4, deckCount: 1 })).toMatch(/2 to 6 players/)
    expect(validateGameConfig(7, { handSize: 4, deckCount: 1 })).toMatch(/2 to 6 players/)
    expect(validateGameConfig(4, { handSize: 5, deckCount: 1 })).toMatch(/even/)
    expect(validateGameConfig(4, { handSize: 14, deckCount: 2 })).toMatch(/even/)
    expect(validateGameConfig(4, { handSize: 4, deckCount: 0 })).toMatch(/Deck count/)
    expect(validateGameConfig(4, { handSize: 4, deckCount: 1 })).toBeNull()
  })

  it('requires at least 10 cards left to draw after the deal', () => {
    // 6 × 6 = 36 dealt, 16 left
    expect(validateGameConfig(6, { handSize: 6, deckCount: 1 })).toBeNull()
    // 6 × 8 = 48 dealt, 4 left
    expect(validateGameConfig(6, { handSize: 8, deckCount: 1 })).toMatch(/Only 4 cards/)
    expect(validateGameConfig(6, { handSize: 8, deckCount: 2 })).toBeNull()
    expect(minimumDeckCount(6, 8)).toBe(2)
    expect(minimumDeckCount(2, 4)).toBe(1)
  })

  it('counts every undealt card as left to draw, with no card flipped', () => {
    expect(drawPileAfterDeal(2, { handSize: 4, deckCount: 1 })).toBe(44)
    expect(drawPileAfterDeal(6, { handSize: 12, deckCount: 2 })).toBe(32)
    for (const [players, handSize, deckCount] of [[2, 4, 1], [3, 6, 1], [6, 12, 2]]) {
      const playerIds = Array.from({ length: players }, (_, index) => `p${index}`)
      const config = { handSize, deckCount }
      const { state } = createGame({ gameId: 'g', playerIds, startingPlayerId: 'p0', config }, createSeededRng(1))
      expect(state.drawPile).toHaveLength(drawPileAfterDeal(players, config))
    }
  })
})

describe('createGame', () => {
  const create = (seed: number) => createGame(
    { gameId: 'g1', playerIds: ['a', 'b', 'c'], startingPlayerId: 'b', config: { handSize: 6, deckCount: 1 } },
    createSeededRng(seed),
  )

  it('deals two-row hands with stable slot IDs', () => {
    const { state } = create(1)
    for (const id of ['a', 'b', 'c']) {
      const slots = state.players[id].slots
      expect(slots.map((slot) => [slot.id, slot.row, slot.column])).toEqual([
        ['s0', 0, 0], ['s1', 0, 1], ['s2', 0, 2],
        ['s3', 1, 0], ['s4', 1, 1], ['s5', 1, 2],
      ])
      expect(slots.every((slot) => slot.card)).toBe(true)
    }
    expect(state.drawPile).toHaveLength(52 - 18)
    expect(state.round.currentPlayerId).toBe('b')
  })

  it('uses every card exactly once', () => {
    const { state } = create(1)
    const ids = [
      ...Object.values(state.players).flatMap((player) => player.slots.map((slot) => slot.card?.id)),
      ...state.drawPile.map((card) => card.id),
      ...state.discardPile.map((card) => card.id),
    ]
    expect(new Set(ids).size).toBe(52)
  })

  it('starts with an empty discard pile and no matching window', () => {
    const { state, events } = create(1)
    expect(state.discardPile).toEqual([])
    expect(state.matchingWindow).toBeNull()
    expect(events[0]).toEqual({ audience: 'all', type: 'game-started', seatOrder: ['a', 'b', 'c'], startingPlayerId: 'b', handSize: 6, deckCount: 1 })
  })

  it('is deterministic for a given seed', () => {
    expect(create(5).state).toEqual(create(5).state)
  })

  it('rejects invalid setups', () => {
    expect(() => createGame(
      { gameId: 'g', playerIds: ['a', 'b'], startingPlayerId: 'z', config: { handSize: 4, deckCount: 1 } },
      createSeededRng(1),
    )).toThrow(/starting player/)
    expect(() => createGame(
      { gameId: 'g', playerIds: ['a', 'b'], startingPlayerId: 'a', config: { handSize: 3, deckCount: 1 } },
      createSeededRng(1),
    )).toThrow(/even/)
  })
})

describe('first player', () => {
  it('ranks Ace highest and ignores suits', () => {
    expect(highCardRank({ value: 'A' })).toBeGreaterThan(highCardRank({ value: 'K' }))
    expect(highCardRank({ value: 'K' })).toBeGreaterThan(highCardRank({ value: 'Q' }))
    expect(highCardRank({ value: '10' })).toBeGreaterThan(highCardRank({ value: '9' }))
    expect(highCardRank({ value: '2' })).toBe(2)
  })

  it('picks the unique highest card, with only tied players redrawing', () => {
    let sawRedraw = false
    for (let seed = 0; seed < 200; seed += 1) {
      const players = ['a', 'b', 'c', 'd', 'e', 'f']
      const draw = highCardDraw(players, createSeededRng(seed))
      expect(draw.rounds[0].map((entry) => entry.playerId)).toEqual(players)
      for (let index = 0; index < draw.rounds.length; index += 1) {
        const ranks = draw.rounds[index].map((entry) => highCardRank(entry.card))
        const best = Math.max(...ranks)
        const tied = draw.rounds[index].filter((entry) => highCardRank(entry.card) === best).map((entry) => entry.playerId)
        if (index < draw.rounds.length - 1) {
          expect(tied.length).toBeGreaterThan(1)
          expect(draw.rounds[index + 1].map((entry) => entry.playerId)).toEqual(tied)
          sawRedraw = true
        } else {
          expect(tied).toEqual([draw.winnerId])
        }
      }
    }
    expect(sawRedraw).toBe(true)
  })

  it('starts later games with the previous winner, random among tied winners', () => {
    expect(chooseStartingPlayer(['a', 'b', 'c'], ['c'], createSeededRng(1))).toEqual({ playerId: 'c', method: 'previous-winner' })
    const picks = new Set(Array.from({ length: 20 }, (_, seed) => chooseStartingPlayer(['a', 'b', 'c'], ['a', 'c'], createSeededRng(seed)).playerId))
    expect(picks).toEqual(new Set(['a', 'c']))
  })

  it('falls back to a high-card draw for game 1 or when no winner is still seated', () => {
    expect(chooseStartingPlayer(['a', 'b'], null, createSeededRng(1)).method).toBe('high-card')
    expect(chooseStartingPlayer(['a', 'b'], ['gone'], createSeededRng(1)).method).toBe('high-card')
  })
})
