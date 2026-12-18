import { describe, expect, it } from 'vitest'
import { viewFor } from '../view'
import { expectRejected, run, scenario, slotCard, windowId } from './helpers'

const hands = {
  a: ['AH', '2H', '3H', '4H'],
  b: ['KC', '2S', '3S', '4S'],
  c: ['AD', '2D', '3D', '4D'],
}

function discardPower(rank: string, players: Record<string, string[]> = hands) {
  return run(scenario({ hands: players, draw: [rank, '6C', '6D'] }),
    { type: 'draw-deck', actorId: 'a' },
    { type: 'discard-held', actorId: 'a' },
  )
}

describe('7 and 8: peek at your own card', () => {
  it('reveals the card privately and ends the turn', () => {
    const start = discardPower('7H')
    expect(start.state.turn.power?.type).toBe('own-peek')
    expect(start.state.round.currentPlayerId).toBe('a')
    expect(start.state.matchingWindow?.rank).toBe('7')

    const { state, events } = run(start.state, { type: 'peek-own', actorId: 'a', slotId: 's2' })
    const result = events.find((event) => event.type === 'peek-result')
    expect(result).toMatchObject({ audience: 'a', card: { value: '3', suit: '♥' } })
    expect(events.find((event) => event.type === 'card-peeked')?.audience).toBe('all')
    expect(state.round.currentPlayerId).toBe('b')
  })

  it('can be skipped', () => {
    const { state } = run(discardPower('8S').state, { type: 'skip-power', actorId: 'a' })
    expect(state.round.currentPlayerId).toBe('b')
  })

  it('is only usable by the current player', () => {
    expectRejected(discardPower('8S').state, { type: 'peek-own', actorId: 'b', slotId: 's0' }, 'NOT_YOUR_TURN')
  })
})

describe('9 and 10: peek at an opponent card', () => {
  it('reveals one opponent card privately', () => {
    const start = discardPower('10D')
    expectRejected(start.state, { type: 'peek-opponent', actorId: 'a', target: { playerId: 'a', slotId: 's0' } }, 'INVALID_TARGET')
    const { events } = run(start.state, { type: 'peek-opponent', actorId: 'a', target: { playerId: 'c', slotId: 's1' } })
    expect(events.find((event) => event.type === 'peek-result')).toMatchObject({ audience: 'a', card: { value: '2', suit: '♦' } })
  })
})

describe('Jack: skip the next player', () => {
  it('skips one player in a 3-player game', () => {
    const { state, events } = discardPower('JS')
    expect(events.some((event) => event.type === 'turn-skipped' && event.playerId === 'b')).toBe(true)
    expect(state.round.currentPlayerId).toBe('c')
  })

  it('gives the Jack player another turn in a 2-player game', () => {
    const { state } = discardPower('JS', { a: hands.a, b: hands.b })
    expect(state.round.currentPlayerId).toBe('a')
    expect(state.round.turnNumber).toBe(2)
  })
})

describe('Queen: blind swap', () => {
  it('swaps two cards from different players, including your own', () => {
    const { state } = run(discardPower('QH').state, {
      type: 'queen-swap',
      actorId: 'a',
      first: { playerId: 'a', slotId: 's0' },
      second: { playerId: 'c', slotId: 's3' },
    })
    expect(slotCard(state, 'a', 's0')).toBe('4♦')
    expect(slotCard(state, 'c', 's3')).toBe('A♥')
    expect(state.round.currentPlayerId).toBe('b')
  })

  it('rejects two cards from the same player', () => {
    expectRejected(discardPower('QH').state, {
      type: 'queen-swap',
      actorId: 'a',
      first: { playerId: 'b', slotId: 's0' },
      second: { playerId: 'b', slotId: 's1' },
    }, 'INVALID_TARGET')
  })
})

describe('Kings', () => {
  it('red King has no power', () => {
    const { state } = discardPower('KH')
    expect(state.turn.power).toBeNull()
    expect(state.round.currentPlayerId).toBe('b')
  })

  it('black King reveals two cards privately, then optionally swaps', () => {
    const looked = run(discardPower('KS').state, {
      type: 'king-look',
      actorId: 'a',
      first: { playerId: 'a', slotId: 's0' },
      second: { playerId: 'b', slotId: 's1' },
    })
    expect(looked.events.find((event) => event.type === 'king-result')?.audience).toBe('a')
    expect(viewFor(looked.state, 'a').power?.revealed).toHaveLength(2)
    expect(viewFor(looked.state, 'b').power?.revealed).toBeNull()
    expect(viewFor(looked.state, 'b').power?.selection).toHaveLength(2)

    const decided = run(looked.state, { type: 'king-decide', actorId: 'a', swap: true })
    expect(decided.events.find((event) => event.type === 'king-resolved')).toMatchObject({
      audience: 'all', swapped: true, first: { playerId: 'a', slotId: 's0' }, second: { playerId: 'b', slotId: 's1' },
    })
    const swapped = decided.state
    expect(slotCard(swapped, 'a', 's0')).toBe('2♠')
    expect(slotCard(swapped, 'b', 's1')).toBe('A♥')

    const kept = run(looked.state, { type: 'king-decide', actorId: 'a', swap: false }).state
    expect(slotCard(kept, 'a', 's0')).toBe('A♥')
  })

  it('makes the King player choose again if a match removes a selected card', () => {
    const looked = run(discardPower('KS').state, {
      type: 'king-look',
      actorId: 'a',
      first: { playerId: 'a', slotId: 's0' },
      second: { playerId: 'b', slotId: 's0' },
    }).state
    // b holds K♣ in s0, which matches the discarded K♠ while a is deciding.
    const { state, events } = run(looked, { type: 'match', actorId: 'c', windowId: windowId(looked), target: { playerId: 'b', slotId: 's0' } })
    expect(events.some((event) => event.type === 'power-selection-reset')).toBe(true)
    expect(state.turn.power).toEqual({ type: 'black-king', selection: null })
    expectRejected(state, { type: 'king-decide', actorId: 'a', swap: true }, 'INVALID_STAGE')
    run(state, {
      type: 'king-look',
      actorId: 'a',
      first: { playerId: 'a', slotId: 's0' },
      second: { playerId: 'b', slotId: 's1' },
    })
  })
})
