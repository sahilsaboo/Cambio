import { describe, expect, it } from 'vitest'
import { applyRoundCommand, createRoundState, type RoundCommand, type RoundState } from '../round'
import { scoreCard, scoreRound } from '../scoring'

type RoundInput = RoundCommand extends infer C ? C extends RoundCommand ? Omit<C, 'commandId' | 'expectedRevision'> : never : never

function apply(state: RoundState, command: RoundInput): RoundState {
  const result = applyRoundCommand(state, { ...command, commandId: `c${state.revision}`, expectedRevision: state.revision } as RoundCommand)
  if (!result.ok) throw new Error(result.error.message)
  return result.state
}

const start = () => createRoundState({
  roundId: 'r',
  playerIds: ['a', 'b', 'c', 'd'],
  startingPlayerId: 'a',
  initialCardCounts: { a: 4, b: 4, c: 4, d: 4 },
})

describe('round: removing a player', () => {
  it('passes the turn to the next player when the current player is removed', () => {
    const state = apply(start(), { type: 'remove-player', playerId: 'a' })
    expect(state.currentPlayerId).toBe('b')
    expect(state.players.map((player) => player.id)).toEqual(['b', 'c', 'd'])
  })

  it('drops a removed player from the final-turn queue', () => {
    const called = apply(start(), { type: 'call-cambio', actorId: 'a' })
    const state = apply(called, { type: 'remove-player', playerId: 'c' })
    expect(state.finalTurnsRemaining).toEqual(['b', 'd'])
  })

  it('ends the round when the last final turn is removed', () => {
    let state = apply(start(), { type: 'remove-player', playerId: 'd' })
    state = apply(state, { type: 'call-cambio', actorId: 'a' })
    state = apply(state, { type: 'begin-turn', actorId: 'b' })
    state = apply(state, { type: 'end-turn', actorId: 'b' })
    state = apply(state, { type: 'remove-player', playerId: 'c' })
    expect(state.phase).toBe('ended')
  })
})

describe('scoring', () => {
  it('scores red Kings as −1 and black Kings as 13', () => {
    expect(scoreCard({ value: 'K', suit: '♦' })).toBe(-1)
    expect(scoreCard({ value: 'K', suit: '♠' })).toBe(13)
    expect(scoreCard({ value: 'A', suit: '♠' })).toBe(1)
    expect(scoreCard({ value: 'Q', suit: '♠' })).toBe(12)
  })

  it('a caller tied for lowest loses and the tied players win', () => {
    const result = scoreRound('a', [
      { playerId: 'a', cards: [{ value: '3', suit: '♠' }] },
      { playerId: 'b', cards: [{ value: '3', suit: '♥' }] },
      { playerId: 'c', cards: [{ value: '9', suit: '♥' }] },
    ])
    expect(result.callerOutcome).toBe('lost-to-tie')
    expect(result.winnerIds).toEqual(['b'])
  })
})
