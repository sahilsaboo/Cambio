import { describe, expect, it } from 'vitest'
import { expectRejected, run, scenario, slotCard, topDiscard } from './helpers'

const hands = {
  a: ['AH', '2H', '3H', '4H'],
  b: ['AS', '2S', '3S', '4S'],
  c: ['AD', '2D', '3D', '4D'],
}

describe('drawing from the deck', () => {
  it('shows the drawn card only to the drawer', () => {
    const { state, events } = run(scenario({ hands, draw: ['5H', '6C'] }), { type: 'draw-deck', actorId: 'a' })
    expect(state.turn.held?.card.value).toBe('5')
    const drawn = events.find((event) => event.type === 'card-drawn')
    expect(drawn).toMatchObject({ audience: 'all', playerId: 'a', source: 'deck' })
    expect(drawn && 'card' in drawn).toBe(false)
    expect(events.find((event) => event.type === 'held-card')?.audience).toBe('a')
  })

  it('only allows the current player to draw once per turn', () => {
    const start = scenario({ hands })
    expectRejected(start, { type: 'draw-deck', actorId: 'b' }, 'NOT_YOUR_TURN')
    const { state } = run(start, { type: 'draw-deck', actorId: 'a' })
    expectRejected(state, { type: 'draw-deck', actorId: 'a' }, 'INVALID_STAGE')
    expectRejected(state, { type: 'call-cambio', actorId: 'a' }, 'INVALID_STAGE')
  })

  it('replaces a card, discards the old one face-up, opens matching, and passes the turn', () => {
    const { state, events } = run(scenario({ hands, draw: ['5H'] }),
      { type: 'draw-deck', actorId: 'a' },
      { type: 'swap-held', actorId: 'a', slotId: 's1' },
    )
    expect(slotCard(state, 'a', 's1')).toBe('5♥')
    expect(topDiscard(state)).toBe('2♥')
    expect(state.matchingWindow?.rank).toBe('2')
    expect(state.round.currentPlayerId).toBe('b')
    expect(events.some((event) => event.type === 'turn-started' && event.playerId === 'b')).toBe(true)
  })

  it('discards the drawn card directly', () => {
    const { state } = run(scenario({ hands, draw: ['5H'] }),
      { type: 'draw-deck', actorId: 'a' },
      { type: 'discard-held', actorId: 'a' },
    )
    expect(topDiscard(state)).toBe('5♥')
    expect(state.matchingWindow?.rank).toBe('5')
    expect(state.round.currentPlayerId).toBe('b')
  })

  it('does not activate a power card revealed by a replacement', () => {
    const { state } = run(scenario({ hands: { ...hands, a: ['7H', '2H', '3H', '4H'] }, draw: ['5H'] }),
      { type: 'draw-deck', actorId: 'a' },
      { type: 'swap-held', actorId: 'a', slotId: 's0' },
    )
    expect(topDiscard(state)).toBe('7♥')
    expect(state.turn.power).toBeNull()
    expect(state.round.currentPlayerId).toBe('b')
  })
})

describe('taking the discard', () => {
  it('must replace a card and cannot be discarded again', () => {
    const { state, events } = run(scenario({ hands, discard: ['9C', '6D'] }), { type: 'take-discard', actorId: 'a' })
    expect(events.find((event) => event.type === 'card-drawn')).toMatchObject({ source: 'discard', card: { value: '6' } })
    expectRejected(state, { type: 'discard-held', actorId: 'a' }, 'MUST_SWAP')
    const swapped = run(state, { type: 'swap-held', actorId: 'a', slotId: 's0' }).state
    expect(slotCard(swapped, 'a', 's0')).toBe('6♦')
    expect(topDiscard(swapped)).toBe('A♥')
  })

  it('lets the first player take the random starting discard', () => {
    const { state } = run(scenario({ hands, discard: ['QS'] }),
      { type: 'take-discard', actorId: 'a' },
      { type: 'swap-held', actorId: 'a', slotId: 's3' },
    )
    expect(slotCard(state, 'a', 's3')).toBe('Q♠')
  })
})

describe('draw pile', () => {
  it('reshuffles the discards under the top card when the draw pile runs out', () => {
    const { state, events } = run(scenario({ hands, draw: [], discard: ['2C', '3C', '9D'] }), { type: 'draw-deck', actorId: 'a' })
    expect(events.some((event) => event.type === 'deck-reshuffled')).toBe(true)
    expect(topDiscard(state)).toBe('9♦')
    expect(state.discardPile).toHaveLength(1)
    expect(state.drawPile).toHaveLength(1)
    expect(['2', '3']).toContain(state.turn.held?.card.value)
  })

  it('rejects a draw when nothing is left to draw', () => {
    expectRejected(scenario({ hands, draw: [], discard: ['9D'] }), { type: 'draw-deck', actorId: 'a' }, 'NO_CARDS_TO_DRAW')
  })
})
