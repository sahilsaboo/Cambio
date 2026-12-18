import { describe, expect, it } from 'vitest'
import { gamePhase } from '../reducer'
import { expectRejected, run, scenario, slotCard, windowId } from './helpers'
import type { GameCommand, GameState } from '../types'

const hands = {
  a: ['AH', 'KH', '2H', '3H'], // 1 - 1 + 2 + 3 = 5
  b: ['5S', '6S', '7S', '8S'], // 26
  c: ['9D', 'JD', 'QD', '6D'], // 38
}

const drawAndDiscard = (actorId: string): GameCommand[] => [
  { type: 'draw-deck', actorId },
  { type: 'discard-held', actorId },
]

/** a calls Cambio; b is next with a final turn. */
function cambioCalled(players = hands, draw = ['2C', '3C', '4C', '6C']): GameState {
  return run(scenario({ hands: players, draw }), { type: 'call-cambio', actorId: 'a' }).state
}

describe('calling Cambio', () => {
  it('is only allowed at the start of your turn', () => {
    const drawn = run(scenario({ hands }), { type: 'draw-deck', actorId: 'a' }).state
    expectRejected(drawn, { type: 'call-cambio', actorId: 'a' }, 'INVALID_STAGE')
    expectRejected(scenario({ hands }), { type: 'call-cambio', actorId: 'b' }, 'NOT_YOUR_TURN')
  })

  it('gives every other player one final turn', () => {
    const state = cambioCalled()
    expect(gamePhase(state)).toBe('final-turns')
    expect(state.round.callerId).toBe('a')
    expect(state.round.currentPlayerId).toBe('b')
    const afterB = run(state, ...drawAndDiscard('b')).state
    expect(afterB.round.currentPlayerId).toBe('c')
    const afterC = run(afterB, ...drawAndDiscard('c')).state
    expect(gamePhase(afterC)).toBe('done-window')
    expect(afterC.matchingWindow).not.toBeNull()
  })

  it('protects the caller’s cards and freezes the caller', () => {
    const state = run(cambioCalled(hands, ['2C', '3C']), ...drawAndDiscard('b')).state
    const id = windowId(state)
    expectRejected(state, { type: 'match', actorId: 'c', windowId: id, target: { playerId: 'a', slotId: 's2' } }, 'TARGET_PROTECTED')
    expectRejected(state, { type: 'match', actorId: 'a', windowId: id, target: { playerId: 'b', slotId: 's0' } }, 'CALLER_FROZEN')
  })

  it('blocks powers from targeting the caller', () => {
    const queen = run(cambioCalled(hands, ['QC', '2C']), ...drawAndDiscard('b')).state
    expectRejected(queen, {
      type: 'queen-swap',
      actorId: 'b',
      first: { playerId: 'a', slotId: 's0' },
      second: { playerId: 'c', slotId: 's0' },
    }, 'TARGET_PROTECTED')
  })

  it('cannot be called while any matched card is still owed', () => {
    const start = run(scenario({ hands: { ...hands, c: ['5D', 'JD', 'QD', '6D'] }, draw: ['5C', '2C'] }), ...drawAndDiscard('a')).state
    const owed = run(start, { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'b', slotId: 's0' } }).state
    expectRejected(owed, { type: 'call-cambio', actorId: 'b' }, 'WAITING_FOR_GIVE')
  })

  it('is called automatically when a player with no cards starts a turn', () => {
    const start = run(scenario({ hands: { a: ['5H', '5D'], b: ['2S', '3S'] }, draw: ['5C', '2C', '3C'] }), ...drawAndDiscard('a')).state
    const id = windowId(start)
    const empty = run(start,
      { type: 'match', actorId: 'a', windowId: id, target: { playerId: 'a', slotId: 's0' } },
      { type: 'match', actorId: 'a', windowId: id, target: { playerId: 'a', slotId: 's1' } },
    ).state
    const { state, events } = run(empty, ...drawAndDiscard('b'))
    expect(events.find((event) => event.type === 'cambio-called')).toMatchObject({ callerId: 'a', automatic: true })
    expect(gamePhase(state)).toBe('final-turns')
    expect(state.round.currentPlayerId).toBe('b')
  })

  it('a Jack in final turns skips the next final turn', () => {
    const { state } = run(cambioCalled(hands, ['JC', '2C']), ...drawAndDiscard('b'))
    expect(gamePhase(state)).toBe('done-window')
  })
})

describe('end-of-round Done window', () => {
  function doneWindow(): GameState {
    return run(cambioCalled(hands, ['4C', '6C', '2C', '3C']), ...drawAndDiscard('b'), ...drawAndDiscard('c')).state
  }

  it('waits for every non-caller to tap Done, then scores', () => {
    const start = doneWindow()
    expectRejected(start, { type: 'mark-done', actorId: 'a' }, 'ALREADY_DONE')
    const oneDone = run(start, { type: 'mark-done', actorId: 'b' }).state
    expect(oneDone.result).toBeNull()
    expectRejected(oneDone, { type: 'mark-done', actorId: 'b' }, 'ALREADY_DONE')
    const { state, events } = run(oneDone, { type: 'mark-done', actorId: 'c' })
    expect(gamePhase(state)).toBe('ended')
    expect(state.matchingWindow).toBeNull()
    expect(events.find((event) => event.type === 'round-scored')?.audience).toBe('all')
    expect(state.result?.score.winnerIds).toEqual(['a'])
    expect(state.result?.score.standings).toEqual([
      { playerId: 'a', score: 5 },
      { playerId: 'b', score: 26 },
      { playerId: 'c', score: 38 },
    ])
    expectRejected(state, { type: 'draw-deck', actorId: 'b' }, 'GAME_OVER')
  })

  it('is only available after the final turn', () => {
    expectRejected(cambioCalled(), { type: 'mark-done', actorId: 'b' }, 'INVALID_PHASE')
  })

  it('still allows matching, and done players stop matching', () => {
    const start = doneWindow() // last discard was the 6♣
    const id = windowId(start)
    const matched = run(start, { type: 'match', actorId: 'c', windowId: id, target: { playerId: 'c', slotId: 's3' } }).state
    expect(slotCard(matched, 'c', 's3')).toBeNull()
    const done = run(matched, { type: 'mark-done', actorId: 'b' }).state
    expectRejected(done, { type: 'match', actorId: 'b', windowId: id, target: { playerId: 'b', slotId: 's1' } }, 'ALREADY_DONE')
  })

  it('counts unplaced penalty cards in the score', () => {
    const start = doneWindow()
    const { state } = run(start,
      { type: 'match', actorId: 'b', windowId: windowId(start), target: { playerId: 'b', slotId: 's0' } },
      { type: 'mark-done', actorId: 'b' },
      { type: 'mark-done', actorId: 'c' },
    )
    expect(state.result?.hands.b).toHaveLength(5)
    expect(state.result?.score.standings.find((standing) => standing.playerId === 'b')?.score).toBe(26 + 2)
  })

  it('requires a matcher to give their card before tapping Done', () => {
    const start = doneWindow()
    const owed = run(start, { type: 'match', actorId: 'b', windowId: windowId(start), target: { playerId: 'c', slotId: 's3' } }).state
    expectRejected(owed, { type: 'mark-done', actorId: 'b' }, 'MUST_GIVE_CARD')
  })
})

describe('nothing left to draw', () => {
  const stuck = (draw: string[] = []) => scenario({ hands, draw, discard: [] })

  it('skips every final turn when nobody can draw, so the round still ends', () => {
    const { state, events } = run(stuck(), { type: 'call-cambio', actorId: 'a' })
    expect(events.flatMap((event) => (event.type === 'turn-skipped' ? [event.playerId] : []))).toEqual(['b', 'c'])
    expect(events.some((event) => event.type === 'final-turns-ended')).toBe(true)
    expect(gamePhase(state)).toBe('done-window')
    const scored = run(state, { type: 'mark-done', actorId: 'b' }, { type: 'mark-done', actorId: 'c' }).state
    expect(scored.result?.score.callerOutcome).toBe('won')
  })

  it('skips a final turn once the last card is drawn, but only after cards are placed', () => {
    // b draws the last card and discards it: one discard is not enough to reshuffle.
    const afterB = run(stuck(['5C', '9C']), { type: 'call-cambio', actorId: 'a' }, ...drawAndDiscard('b')).state
    expect(afterB.round.currentPlayerId).toBe('c')
    // c's wrong match takes the last card as a penalty, so c cannot draw, but must place it first.
    const penalized = run(afterB, { type: 'match', actorId: 'c', windowId: windowId(afterB), target: { playerId: 'c', slotId: 's0' } }).state
    expect(penalized.drawPile).toHaveLength(0)
    expect(gamePhase(penalized)).toBe('final-turns')
    expect(penalized.round.currentPlayerId).toBe('c')
    const { state, events } = run(penalized, { type: 'place-card', actorId: 'c', placement: { newInRow: 0 } })
    expect(events.some((event) => event.type === 'turn-skipped' && event.playerId === 'c')).toBe(true)
    expect(gamePhase(state)).toBe('done-window')
  })
})

describe('host decisions for disconnected players', () => {
  it('forfeits a turn at the start', () => {
    const { state, events } = run(scenario({ hands }), { type: 'host-forfeit-turn', playerId: 'a' })
    expect(events.some((event) => event.type === 'turn-forfeited')).toBe(true)
    expect(state.round.currentPlayerId).toBe('b')
  })

  it('forfeits mid-turn by discarding a card drawn from the deck', () => {
    const drawn = run(scenario({ hands, draw: ['9C', '2C'] }), { type: 'draw-deck', actorId: 'a' }).state
    const { state } = run(drawn, { type: 'host-forfeit-turn', playerId: 'a' })
    expect(state.discardPile.at(-1)?.value).toBe('9')
    expect(state.matchingWindow?.rank).toBe('9')
    expect(state.turn.power).toBeNull()
  })

  it('resolves a disconnected giver: random board card given, then placed for the receiver', () => {
    const start = run(scenario({ hands: { ...hands, c: ['5D', 'JD', 'QD', '6D'] }, draw: ['5C', '2C'] }), ...drawAndDiscard('a')).state
    const owed = run(start, { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'b', slotId: 's0' } }).state
    expectRejected(owed, { type: 'host-resolve-pending', playerId: 'b' }, 'NOTHING_PENDING')

    const given = run(owed, { type: 'host-resolve-pending', playerId: 'c' })
    expect(given.events.some((event) => event.type === 'pending-resolved-by-host')).toBe(true)
    expect(given.state.pendingGives).toEqual([])
    expect(given.state.players.c.slots.filter((slot) => slot.card)).toHaveLength(3)
    expect(given.state.players.b.pendingCards).toHaveLength(1)

    const placed = run(given.state, { type: 'host-resolve-pending', playerId: 'b' }).state
    expect(slotCard(placed, 'b', 's0')).not.toBeNull()
    expect(placed.players.b.slots).toHaveLength(4)
    run(placed, { type: 'draw-deck', actorId: 'b' })
  })

  it('host placement adds a new position when the board is full', () => {
    const start = run(scenario({ hands, draw: ['5C', '2C'] }), ...drawAndDiscard('a')).state
    const penalized = run(start, { type: 'match', actorId: 'c', windowId: windowId(start), target: { playerId: 'c', slotId: 's0' } }).state
    const { state } = run(penalized, { type: 'host-resolve-pending', playerId: 'c' })
    expect(state.players.c.slots).toHaveLength(5)
    expect(state.players.c.pendingCards).toHaveLength(0)
  })

  it('removes a player: their cards go to the bottom of the draw pile', () => {
    const before = scenario({ hands, draw: ['2C', '3C'] })
    const { state } = run(before, { type: 'host-remove-player', playerId: 'b' })
    expect(state.seatOrder).toEqual(['a', 'c'])
    expect(state.players.b).toBeUndefined()
    expect(state.removedPlayerIds).toEqual(['b'])
    expect(state.drawPile).toHaveLength(6)
    expect(state.drawPile.slice(0, 2).map((drawn) => drawn.value)).toEqual(['2', '3'])
    expect(new Set(state.drawPile.slice(2).map((drawn) => drawn.suit))).toEqual(new Set(['♠']))
  })

  it('passes the turn on when the current player is removed', () => {
    const drawn = run(scenario({ hands }), { type: 'draw-deck', actorId: 'a' }).state
    const { state } = run(drawn, { type: 'host-remove-player', playerId: 'a' })
    expect(state.round.currentPlayerId).toBe('b')
    expect(state.turn.held).toBeNull()
  })

  it('cannot remove the caller or leave fewer than two players', () => {
    expectRejected(cambioCalled(), { type: 'host-remove-player', playerId: 'a' }, 'TARGET_PROTECTED')
    const twoLeft = run(scenario({ hands }), { type: 'host-remove-player', playerId: 'c' }).state
    expectRejected(twoLeft, { type: 'host-remove-player', playerId: 'b' }, 'TOO_FEW_PLAYERS')
  })

  it('records removed players in the result', () => {
    const { state } = run(cambioCalled(),
      { type: 'host-remove-player', playerId: 'c' },
      ...drawAndDiscard('b'),
      { type: 'mark-done', actorId: 'b' },
    )
    expect(state.result?.removedPlayerIds).toEqual(['c'])
    expect(state.result?.score.standings.map((standing) => standing.playerId)).toEqual(['a', 'b'])
  })
})
