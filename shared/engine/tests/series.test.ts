import { describe, expect, it } from 'vitest'
import {
  addSeriesPlayer,
  canPlayGame,
  changeBestOf,
  createSeries,
  endSeries,
  proposeExtension,
  recordSeriesGame,
  removeSeriesPlayer,
  validateBestOf,
  voteOnExtension,
} from '../series'

const start = (bestOf = 3, players = ['a', 'b', 'c']) => createSeries(1, players, bestOf)

describe('series basics', () => {
  it('needs ceil(X/2) wins and only accepts odd lengths', () => {
    expect(start(3).targetWins).toBe(2)
    expect(start(5).targetWins).toBe(3)
    expect(start(1).targetWins).toBe(1)
    expect(validateBestOf(4)).toMatch(/odd/)
    expect(validateBestOf(17)).toMatch(/odd/)
    expect(() => start(2)).toThrow(/odd/)
  })

  it('counts a win for every winner of a tied game', () => {
    const series = recordSeriesGame(start(), ['a', 'b'])
    expect(series.wins).toEqual({ a: 1, b: 1, c: 0 })
    expect(series.status).toBe('active')
    expect(series.gamesPlayed).toBe(1)
  })
})

describe('reaching the target', () => {
  it('opens an extension decision when one player reaches it', () => {
    const series = recordSeriesGame(recordSeriesGame(start(), ['a']), ['a'])
    expect(series.status).toBe('extension-pending')
    expect(series.leaderIds).toEqual(['a'])
    expect(series.extension).toEqual({ sequence: 1, proposedBestOf: null, votes: {} })
    expect(canPlayGame(series)).toBe(false)
    expect(() => recordSeriesGame(series, ['b'])).toThrow(/Resolve/)
  })

  it('ends with the leader as winner when the host ends it', () => {
    const series = endSeries(recordSeriesGame(start(1), ['b']))
    expect(series.status).toBe('complete')
    expect(series.winnerId).toBe('b')
  })

  it('extends on a unanimous yes and ends on any no', () => {
    const reached = proposeExtension(recordSeriesGame(start(1), ['a']), 5)
    expect(() => proposeExtension(reached, 7)).toThrow(/already/)
    const twoYes = voteOnExtension(voteOnExtension(reached, 'a', true), 'b', true)
    expect(twoYes.status).toBe('extension-pending')
    expect(() => voteOnExtension(twoYes, 'b', true)).toThrow(/already voted/)
    const extended = voteOnExtension(twoYes, 'c', true)
    expect(extended).toMatchObject({ status: 'active', bestOf: 5, targetWins: 3, extension: null, leaderIds: [] })

    const declined = voteOnExtension(reached, 'c', false)
    expect(declined).toMatchObject({ status: 'complete', winnerId: 'a' })
  })

  it('requires the extension to need more wins than the leader has', () => {
    const reached = recordSeriesGame(recordSeriesGame(start(3), ['a']), ['a'])
    expect(() => proposeExtension(reached, 3)).toThrow(/more than 2/)
    expect(proposeExtension(reached, 5).extension?.proposedBestOf).toBe(5)
  })
})

describe('tiebreaks', () => {
  it('goes to a tiebreak when several players reach the target together', () => {
    const series = recordSeriesGame(start(1), ['a', 'b'])
    expect(series).toMatchObject({ status: 'tiebreak', leaderIds: ['a', 'b'] })
    expect(canPlayGame(series)).toBe(true)
  })

  it('stays in the tiebreak until exactly one tied leader wins', () => {
    const tied = recordSeriesGame(start(1), ['a', 'b'])
    expect(recordSeriesGame(tied, ['c'])).toMatchObject({ status: 'tiebreak', leaderIds: ['a', 'b'] })
    expect(recordSeriesGame(tied, ['a', 'b'])).toMatchObject({ status: 'tiebreak', leaderIds: ['a', 'b'] })
    expect(recordSeriesGame(tied, ['b', 'c'])).toMatchObject({ status: 'extension-pending', leaderIds: ['b'] })
  })

  it('narrows a three-way tie to the leaders who won', () => {
    const tied = recordSeriesGame(start(1), ['a', 'b', 'c'])
    expect(recordSeriesGame(tied, ['a', 'c'])).toMatchObject({ status: 'tiebreak', leaderIds: ['a', 'c'] })
  })
})

describe('changing the length between games', () => {
  it('re-evaluates who is at the new target', () => {
    const series = recordSeriesGame(start(5), ['a'])
    expect(changeBestOf(series, 1)).toMatchObject({ status: 'extension-pending', leaderIds: ['a'], changeSequence: 2 })
    const both = recordSeriesGame(series, ['b'])
    expect(changeBestOf(both, 1)).toMatchObject({ status: 'tiebreak', leaderIds: ['a', 'b'] })
    expect(changeBestOf(series, 7)).toMatchObject({ status: 'active', targetWins: 4, changeSequence: 1 })
  })
})

describe('players joining and leaving', () => {
  it('adds a new player with zero wins', () => {
    const series = addSeriesPlayer(recordSeriesGame(start(), ['a']), 'd')
    expect(series.playerIds).toEqual(['a', 'b', 'c', 'd'])
    expect(series.wins.d).toBe(0)
  })

  it('a leaving voter no longer blocks a unanimous extension', () => {
    const proposed = proposeExtension(recordSeriesGame(start(1), ['a']), 3)
    const voted = voteOnExtension(voteOnExtension(proposed, 'a', true), 'b', true)
    const extended = removeSeriesPlayer(voted, 'c')
    expect(extended).toMatchObject({ status: 'active', bestOf: 3, formerPlayerIds: ['c'] })
  })

  it('a leaving leader reopens the series', () => {
    const reached = recordSeriesGame(start(1), ['a'])
    expect(removeSeriesPlayer(reached, 'a')).toMatchObject({ status: 'active', leaderIds: [], extension: null })
    const tied = recordSeriesGame(start(1), ['a', 'b'])
    expect(removeSeriesPlayer(tied, 'a')).toMatchObject({ status: 'extension-pending', leaderIds: ['b'] })
  })
})
