import { beforeEach, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { createTrackingDb, rpc } from './db'

let db: PGlite
let gameCount = 0

interface LeaderRow {
  display_name: string
  games_played: number
  game_wins: number
  matches_played: number
  match_wins: number
}

/** Records one standalone game. The first listed player calls Cambio. */
async function game(winners: string[], losers: string[], matchId: string | null = null) {
  gameCount += 1
  const names = [...winners, ...losers]
  await rpc(db, 'record_completed_game', {
    p_authority_game_id: `g${gameCount}`,
    p_authority_room_id: 'room-1',
    p_authority_match_id: matchId,
    p_game_number: matchId ? gameCount : null,
    p_caller_name: names[0],
    p_players: names.map((display_name, seat) => ({
      display_name, seat, score: winners.includes(display_name) ? 2 : 9, card_count: 3,
      winner: winners.includes(display_name), called_cambio: seat === 0,
    })),
  })
}

async function leaderboard(limit?: number | null, role = 'anon') {
  await db.exec(`set role ${role}`)
  try {
    const { rows } = limit === undefined
      ? await db.query<LeaderRow>('select * from public.get_leaderboard()')
      : await db.query<LeaderRow>('select * from public.get_leaderboard($1)', [limit])
    return rows
  } finally {
    await db.exec('reset role')
  }
}

const summary = (rows: LeaderRow[]) => rows.map((row) => [row.display_name, row.game_wins, row.games_played])

beforeEach(async () => {
  db = await createTrackingDb()
  gameCount = 0
})

describe('get_leaderboard', () => {
  it('returns an empty list before any games are recorded', async () => {
    expect(await leaderboard(10)).toEqual([])
  })

  it('ranks by game wins, then win rate, then case-insensitive name', async () => {
    // Ada 3/4, Bo 3/5, Cy 2/2, plus two 1/1 players to exercise the name tie-break.
    await game(['Ada'], ['Bo'])
    await game(['Ada'], ['Bo'])
    await game(['Bo'], ['Ada'])
    await game(['Ada', 'Bo'], ['Cy'])
    await game(['Bo'], ['Cy'])
    await game(['Cy'], ['Dee'])
    await game(['Cy'], ['Dee'])
    await game(['zed'], ['Dee'])
    await game(['Amy'], ['Dee'])

    expect(summary(await leaderboard(10))).toEqual([
      ['Ada', 3, 4],
      ['Bo', 3, 5],
      ['Cy', 2, 4],
      ['Amy', 1, 1],
      ['zed', 1, 1],
      ['Dee', 0, 4],
    ])
  })

  it('counts a shared win for every winner', async () => {
    await game(['Ada', 'Bo'], ['Cy'])
    const rows = await leaderboard(10)
    expect(summary(rows)).toEqual([['Ada', 1, 1], ['Bo', 1, 1], ['Cy', 0, 1]])
  })

  it('reports series played and won for completed matches only', async () => {
    await rpc(db, 'start_tracked_match', {
      p_authority_match_id: 'm1', p_authority_room_id: 'room-1', p_best_of: 1,
      p_players: [{ display_name: 'Ada', seat: 0 }, { display_name: 'Bo', seat: 1 }],
    })
    await game(['Bo'], ['Ada'], 'm1')
    await rpc(db, 'complete_tracked_match', { p_authority_match_id: 'm1', p_winner_name: 'Bo' })
    // An unfinished series does not count toward series played.
    await rpc(db, 'start_tracked_match', {
      p_authority_match_id: 'm2', p_authority_room_id: 'room-1', p_best_of: 3,
      p_players: [{ display_name: 'Ada', seat: 0 }, { display_name: 'Bo', seat: 1 }],
    })

    expect(await leaderboard(10)).toEqual([
      { display_name: 'Bo', games_played: 1, game_wins: 1, matches_played: 1, match_wins: 1 },
      { display_name: 'Ada', games_played: 1, game_wins: 0, matches_played: 1, match_wins: 0 },
    ])
  })

  it('defaults to 10 rows and clamps the limit between 1 and 50', async () => {
    const names = Array.from({ length: 60 }, (_, index) => `Player ${String(index).padStart(2, '0')}`)
    await game(names.slice(0, 30), names.slice(30))

    expect(await leaderboard()).toHaveLength(10)
    expect(await leaderboard(null)).toHaveLength(10)
    expect(await leaderboard(0)).toHaveLength(1)
    expect(await leaderboard(-5)).toHaveLength(1)
    expect(await leaderboard(3)).toHaveLength(3)
    expect(await leaderboard(1000)).toHaveLength(50)
  })

  it('is callable by anon and authenticated but exposes only names and counts', async () => {
    await game(['Ada'], ['Bo'])
    const rows = await leaderboard(10, 'anon')
    expect(Object.keys(rows[0]).sort()).toEqual(['display_name', 'game_wins', 'games_played', 'match_wins', 'matches_played'])
    await expect(leaderboard(10, 'authenticated')).resolves.toHaveLength(2)
    // The leaderboard does not open the underlying tables to browsers.
    await db.exec('set role anon')
    try {
      await expect(db.query('select * from public.game_players')).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec('reset role')
    }
  })
})

describe('get_player_totals', () => {
  async function totals(name: string | null, role = 'anon') {
    await db.exec(`set role ${role}`)
    try {
      const { rows } = await db.query<Omit<LeaderRow, 'display_name'>>('select * from public.get_player_totals($1)', [name])
      return rows
    } finally {
      await db.exec('reset role')
    }
  }

  it('counts a 3-player game once, unlike summing head-to-head pairs', async () => {
    await game(['Ada'], ['Bo', 'Cy'])
    expect(await totals('Ada')).toEqual([{ games_played: 1, game_wins: 1, matches_played: 0, match_wins: 0 }])
    // The head-to-head view sees that one game twice (once per opponent).
    const { rows } = await db.query<{ games: number; wins: number }>(
      'select sum(games_played)::int as games, sum(game_wins)::int as wins from public.get_rivalry_summary($1)', ['Ada'])
    expect(rows[0]).toEqual({ games: 2, wins: 2 })
  })

  it('counts completed series once each and ignores unfinished ones', async () => {
    const trio = [{ display_name: 'Ada', seat: 0 }, { display_name: 'Bo', seat: 1 }, { display_name: 'Cy', seat: 2 }]
    await rpc(db, 'start_tracked_match', { p_authority_match_id: 'm1', p_authority_room_id: 'room-1', p_best_of: 1, p_players: trio })
    await game(['Ada'], ['Bo', 'Cy'], 'm1')
    await rpc(db, 'complete_tracked_match', { p_authority_match_id: 'm1', p_winner_name: 'Ada' })
    await rpc(db, 'start_tracked_match', { p_authority_match_id: 'm2', p_authority_room_id: 'room-1', p_best_of: 3, p_players: trio })

    expect(await totals('Ada')).toEqual([{ games_played: 1, game_wins: 1, matches_played: 1, match_wins: 1 }])
    expect(await totals('Bo')).toEqual([{ games_played: 1, game_wins: 0, matches_played: 1, match_wins: 0 }])
  })

  it('matches names case-insensitively and agrees with the leaderboard', async () => {
    await game(['Ada'], ['Bo'])
    await game(['Bo'], ['Ada', 'Cy'])
    const board = (await leaderboard(10)).find((row) => row.display_name === 'Ada')
    expect(await totals('  aDA ')).toEqual([{
      games_played: board?.games_played, game_wins: board?.game_wins, matches_played: board?.matches_played, match_wins: board?.match_wins,
    }])
  })

  it('returns one row of zeros for unknown or missing names', async () => {
    const zeros = [{ games_played: 0, game_wins: 0, matches_played: 0, match_wins: 0 }]
    expect(await totals('Nobody')).toEqual(zeros)
    expect(await totals(null)).toEqual(zeros)
  })

  it('is callable by anon and authenticated, while the totals view stays private', async () => {
    await game(['Ada'], ['Bo'])
    await expect(totals('Ada', 'authenticated')).resolves.toHaveLength(1)
    await db.exec('set role anon')
    try {
      await expect(db.query('select * from public.player_totals')).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec('reset role')
    }
  })
})
