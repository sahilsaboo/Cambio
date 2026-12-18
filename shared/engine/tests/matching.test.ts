import { describe, expect, it } from 'vitest'
import { cardCount } from '../reducer'
import { expectRejected, run, scenario, slotCard, topDiscard, windowId } from './helpers'

const hands = {
  a: ['5H', '6H', '5D', '8H'],
  b: ['5S', '2S', '3S', '4S'],
  c: ['9D', 'JD', 'QD', '6D'],
}

/** a draws and discards a 5, opening a matching window on rank 5. b is now current. */
function fiveWindow(players: Record<string, string[]> = hands) {
  return run(scenario({ hands: players, draw: ['5C', '9H', '2C', '3C'] }),
    { type: 'draw-deck', actorId: 'a' },
    { type: 'discard-held', actorId: 'a' },
  ).state
}

describe('matching your own card', () => {
  it('removes a correct match and leaves the position empty', () => {
    const start = fiveWindow()
    const { state, events } = run(start, { type: 'match', actorId: 'a', windowId: windowId(start), target: { playerId: 'a', slotId: 's0' } })
    expect(events.find((event) => event.type === 'match-attempted')).toMatchObject({ audience: 'all', correct: true, card: { value: '5' } })
    expect(slotCard(state, 'a', 's0')).toBeNull()
    expect(state.players.a.slots).toHaveLength(4)
    expect(topDiscard(state)).toBe('5♥')
    expect(state.round.players.find((player) => player.id === 'a')?.cardCount).toBe(3)
  })

  it('allows the same player to match more than once in one window', () => {
    const start = fiveWindow()
    const { state } = run(start,
      { type: 'match', actorId: 'a', windowId: windowId(start), target: { playerId: 'a', slotId: 's0' } },
      { type: 'match', actorId: 'a', windowId: windowId(start), target: { playerId: 'a', slotId: 's2' } },
    )
    expect(cardCount(state, 'a')).toBe(2)
  })

  it('reveals a wrong guess to everyone, returns it, and deals a penalty to place', () => {
    const start = fiveWindow()
    const { state, events } = run(start, { type: 'match', actorId: 'a', windowId: windowId(start), target: { playerId: 'a', slotId: 's1' } })
    expect(events.find((event) => event.type === 'match-attempted')).toMatchObject({ audience: 'all', correct: false, card: { value: '6' } })
    expect(slotCard(state, 'a', 's1')).toBe('6♥')
    expect(state.players.a.pendingCards).toHaveLength(1)
    expect(cardCount(state, 'a')).toBe(5)
  })
})

describe('matching an opponent card', () => {
  it('removes the card, then the matcher gives one of theirs and the receiver places it', () => {
    const start = fiveWindow()
    const matched = run(start, { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'b', slotId: 's0' } })
    expect(slotCard(matched.state, 'b', 's0')).toBeNull()
    expect(matched.state.pendingGives).toEqual([{ giverId: 'c', recipientId: 'b' }])
    expectRejected(matched.state, { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'a', slotId: 's0' } }, 'MUST_GIVE_CARD')

    const given = run(matched.state, { type: 'give-card', actorId: 'c', slotId: 's3' }).state
    expect(slotCard(given, 'c', 's3')).toBeNull()
    expect(given.players.b.pendingCards.map((pending) => pending.value)).toEqual(['6'])

    const placed = run(given, { type: 'place-card', actorId: 'b', placement: { newInRow: 1 } })
    const newSlot = placed.state.players.b.slots.at(-1)
    expect(newSlot).toMatchObject({ id: 's4', row: 1, column: 2 })
    expect(slotCard(placed.state, 'b', 's4')).toBe('6♦')
  })

  it('lets the receiver place into an existing empty position', () => {
    const start = fiveWindow()
    const { state } = run(start,
      { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'b', slotId: 's0' } },
      { type: 'give-card', actorId: 'c', slotId: 's3' },
      { type: 'place-card', actorId: 'b', placement: { slotId: 's0' } },
    )
    expect(slotCard(state, 'b', 's0')).toBe('6♦')
    expectRejected(state, { type: 'place-card', actorId: 'b', placement: { slotId: 's0' } }, 'INVALID_STAGE')
  })

  it('a wrong guess leaves the opponent card in place and penalizes the matcher', () => {
    const start = fiveWindow()
    const { state } = run(start, { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'b', slotId: 's1' } })
    expect(slotCard(state, 'b', 's1')).toBe('2♠')
    expect(state.players.c.pendingCards).toHaveLength(1)
    expect(state.players.b.pendingCards).toHaveLength(0)
  })

  it('a matcher with no cards left gives nothing', () => {
    const start = fiveWindow({ a: ['5H', '5D'], b: ['5S', '2S'] })
    const id = windowId(start)
    const { state } = run(start,
      { type: 'match', actorId: 'a', windowId: id, target: { playerId: 'a', slotId: 's0' } },
      { type: 'match', actorId: 'a', windowId: id, target: { playerId: 'a', slotId: 's1' } },
      { type: 'match', actorId: 'a', windowId: id, target: { playerId: 'b', slotId: 's0' } },
    )
    expect(state.pendingGives).toEqual([])
    expect(cardCount(state, 'a')).toBe(0)
    expect(cardCount(state, 'b')).toBe(1)
  })
})

describe('pending cards', () => {
  it('must be placed before the receiver starts their turn', () => {
    const start = fiveWindow()
    const penalized = run(start, { type: 'match', actorId: 'b', windowId: windowId(start), target: { playerId: 'b', slotId: 's1' } }).state
    expect(penalized.round.currentPlayerId).toBe('b')
    expectRejected(penalized, { type: 'draw-deck', actorId: 'b' }, 'MUST_PLACE_CARDS')
    expectRejected(penalized, { type: 'call-cambio', actorId: 'b' }, 'MUST_PLACE_CARDS')
    run(penalized,
      { type: 'place-card', actorId: 'b', placement: { newInRow: 0 } },
      { type: 'draw-deck', actorId: 'b' },
    )
  })

  it('an unpaid give blocks the next turn, even for a player not involved', () => {
    // b is current; c matches a's card, so c owes a. Nobody's turn may start until c gives.
    const start = fiveWindow()
    const owed = run(start, { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'a', slotId: 's0' } }).state
    expectRejected(owed, { type: 'draw-deck', actorId: 'b' }, 'WAITING_FOR_GIVE')
    expectRejected(owed, { type: 'take-discard', actorId: 'b' }, 'WAITING_FOR_GIVE')
    expectRejected(owed, { type: 'call-cambio', actorId: 'b' }, 'WAITING_FOR_GIVE')
    const given = run(owed, { type: 'give-card', actorId: 'c', slotId: 's0' }).state
    expectRejected(given, { type: 'draw-deck', actorId: 'b' }, 'WAITING_FOR_PLACEMENT')
    run(given, { type: 'place-card', actorId: 'a', placement: { slotId: 's0' } }, { type: 'draw-deck', actorId: 'b' })
  })

  it('a give owed during a power must be resolved before the next player starts', () => {
    const start = run(scenario({ hands: { ...hands, c: ['9S', 'JD', 'QD', '6D'] }, draw: ['9C', '2C'] }),
      { type: 'draw-deck', actorId: 'a' },
      { type: 'discard-held', actorId: 'a' },
    ).state
    const owed = run(start,
      { type: 'match', actorId: 'b', windowId: windowId(start), target: { playerId: 'c', slotId: 's0' } },
      { type: 'peek-opponent', actorId: 'a', target: { playerId: 'c', slotId: 's1' } },
    ).state
    expect(owed.round.currentPlayerId).toBe('b')
    expectRejected(owed, { type: 'draw-deck', actorId: 'b' }, 'MUST_GIVE_CARD')
  })

  it('an unplaced card blocks the next turn, even for a player not involved', () => {
    // b is current; c guesses wrong and receives a penalty card to place.
    const start = fiveWindow()
    const penalized = run(start, { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'c', slotId: 's0' } }).state
    expectRejected(penalized, { type: 'draw-deck', actorId: 'b' }, 'WAITING_FOR_PLACEMENT')
    expectRejected(penalized, { type: 'call-cambio', actorId: 'b' }, 'WAITING_FOR_PLACEMENT')
    run(penalized, { type: 'place-card', actorId: 'c', placement: { newInRow: 0 } }, { type: 'draw-deck', actorId: 'b' })
  })

  it('a transferred card must be placed before the next turn', () => {
    const start = fiveWindow()
    const given = run(start,
      { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'a', slotId: 's0' } },
      { type: 'give-card', actorId: 'c', slotId: 's1' },
    ).state
    expectRejected(given, { type: 'draw-deck', actorId: 'b' }, 'WAITING_FOR_PLACEMENT')
    run(given, { type: 'place-card', actorId: 'a', placement: { slotId: 's0' } }, { type: 'draw-deck', actorId: 'b' })
  })

  it('an unpaid give blocks the giver’s turn', () => {
    const start = fiveWindow()
    const owed = run(start, { type: 'match', actorId: 'b', windowId: windowId(start), target: { playerId: 'a', slotId: 's0' } }).state
    expectRejected(owed, { type: 'draw-deck', actorId: 'b' }, 'MUST_GIVE_CARD')
  })
})

describe('matching window', () => {
  it('stays open after the turn ends and closes when the next player draws', () => {
    const start = fiveWindow()
    const id = windowId(start)
    run(start, { type: 'match', actorId: 'c', windowId: id, target: { playerId: 'b', slotId: 's0' } })
    const { state, events } = run(start, { type: 'draw-deck', actorId: 'b' })
    expect(events.some((event) => event.type === 'matching-closed')).toBe(true)
    expectRejected(state, { type: 'match', actorId: 'c', windowId: id, target: { playerId: 'b', slotId: 's0' } }, 'MATCH_WINDOW_CLOSED')
  })

  it('rejects a stale window ID and empty positions', () => {
    const start = fiveWindow()
    expectRejected(start, { type: 'match', actorId: 'c', windowId: windowId(start) + 1, target: { playerId: 'b', slotId: 's0' } }, 'MATCH_WINDOW_CLOSED')
    const emptied = run(start, { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'b', slotId: 's0' } }).state
    expectRejected(emptied, { type: 'match', actorId: 'a', windowId: windowId(start), target: { playerId: 'b', slotId: 's0' } }, 'INVALID_TARGET')
  })

  it('stays open while the current player resolves a power', () => {
    const start = run(scenario({ hands: { ...hands, b: ['9S', '2S', '3S', '4S'] }, draw: ['9C'] }),
      { type: 'draw-deck', actorId: 'a' },
      { type: 'discard-held', actorId: 'a' },
    ).state
    expect(start.turn.power?.type).toBe('opponent-peek')
    const matched = run(start, { type: 'match', actorId: 'b', windowId: windowId(start), target: { playerId: 'b', slotId: 's0' } }).state
    expect(slotCard(matched, 'b', 's0')).toBeNull()
    run(matched, { type: 'peek-opponent', actorId: 'a', target: { playerId: 'c', slotId: 's0' } })
  })
})
