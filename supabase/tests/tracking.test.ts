import { beforeEach, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { createTrackingDb, rpc } from './db'

let db: PGlite

const players = (...names: string[]) => names.map((display_name, seat) => ({ display_name, seat }))
const result = (name: string, seat: number, score: number, winner: boolean, called = false) => ({
  display_name: name, seat, score, card_count: 3, winner, called_cambio: called,
})

async function startMatch(id = 'm1', names = ['Sahil', 'Mia', 'Noor'], bestOf = 3) {
  return rpc(db, 'start_tracked_match', { p_authority_match_id: id, p_authority_room_id: 'room-1', p_best_of: bestOf, p_players: players(...names) })
}

async function rivalry(name: string) {
  const { rows } = await db.query<Record<string, unknown>>('select * from public.get_rivalry_summary($1)', [name])
  return rows
}

beforeEach(async () => {
  db = await createTrackingDb()
})

describe('migrations', () => {
  it('apply cleanly and keep mutation functions away from browsers', async () => {
    await expect(startMatch()).resolves.toBeTruthy()
    await expect(rpc(db, 'start_tracked_match', {
      p_authority_match_id: 'x', p_authority_room_id: 'r', p_best_of: 3, p_players: players('A', 'B'),
    }, 'anon')).rejects.toThrow(/permission denied/)
    await expect(rpc(db, 'add_match_player', { p_authority_match_id: 'm1', p_display_name: 'Z', p_seat: 9 }, 'anon')).rejects.toThrow(/permission denied/)
  })
})

describe('recording games', () => {
  it('records a game idempotently and feeds rivalry totals', async () => {
    await startMatch()
    const args = {
      p_authority_game_id: 'g1', p_authority_room_id: 'room-1', p_authority_match_id: 'm1', p_game_number: 1, p_caller_name: 'Sahil',
      p_players: [result('Sahil', 0, 4, true, true), result('Mia', 1, 9, false), result('Noor', 2, 12, false)],
    }
    const first = await rpc(db, 'record_completed_game', args)
    expect(await rpc(db, 'record_completed_game', args)).toBe(first)
    await expect(rpc(db, 'record_completed_game', { ...args, p_players: [result('Sahil', 0, 5, true, true), result('Mia', 1, 9, false), result('Noor', 2, 12, false)] }))
      .rejects.toThrow(/different results/)

    const sahil = await rivalry('sahil')
    expect(sahil.map((row) => [row.opponent_name, row.game_wins, row.game_losses])).toEqual([['Mia', 1, 0], ['Noor', 1, 0]])
  })

  it('accepts negative scores from red Kings', async () => {
    await startMatch()
    await rpc(db, 'record_completed_game', {
      p_authority_game_id: 'g1', p_authority_room_id: 'room-1', p_authority_match_id: 'm1', p_game_number: 1, p_caller_name: 'Mia',
      p_players: [result('Sahil', 0, -1, true), result('Mia', 1, 3, false, true), result('Noor', 2, 12, false)],
    })
    const { rows } = await db.query<{ final_score: number }>('select final_score from public.game_players order by final_score')
    expect(rows[0].final_score).toBe(-1)
  })
})

describe('series membership', () => {
  it('lets a player join mid-series and record games', async () => {
    await startMatch('m1', ['Sahil', 'Mia'])
    await rpc(db, 'add_match_player', { p_authority_match_id: 'm1', p_display_name: 'Noor', p_seat: 2 })
    await rpc(db, 'add_match_player', { p_authority_match_id: 'm1', p_display_name: 'Noor', p_seat: 2 })
    await rpc(db, 'record_completed_game', {
      p_authority_game_id: 'g2', p_authority_room_id: 'room-1', p_authority_match_id: 'm1', p_game_number: 2, p_caller_name: 'Noor',
      p_players: [result('Sahil', 0, 9, false), result('Mia', 1, 8, false), result('Noor', 2, 2, true, true)],
    })
    const { rows } = await db.query<{ count: number }>('select count(*)::int as count from public.match_players')
    expect(rows[0].count).toBe(3)
  })

  it('only current participants count toward a unanimous extension', async () => {
    await startMatch('m1', ['Sahil', 'Mia', 'Noor'], 1)
    await rpc(db, 'offer_match_extension', { p_authority_match_id: 'm1', p_sequence: 1, p_proposed_best_of: 3 })
    expect(await rpc(db, 'vote_match_extension', { p_authority_match_id: 'm1', p_sequence: 1, p_player_name: 'Sahil', p_accepted: true })).toBe('pending')
    expect(await rpc(db, 'vote_match_extension', { p_authority_match_id: 'm1', p_sequence: 1, p_player_name: 'Mia', p_accepted: true })).toBe('pending')
    // Noor leaves without voting: the two remaining yes votes are unanimous.
    expect(await rpc(db, 'leave_match_player', { p_authority_match_id: 'm1', p_display_name: 'Noor' })).toBe('accepted')
    const { rows } = await db.query<{ status: string; current_best_of: number }>('select status, current_best_of from public.matches')
    expect(rows[0]).toEqual({ status: 'active', current_best_of: 3 })
    await expect(rpc(db, 'vote_match_extension', { p_authority_match_id: 'm1', p_sequence: 1, p_player_name: 'Noor', p_accepted: false }))
      .resolves.toBe('accepted')
  })

  it('rejects votes from players who left', async () => {
    await startMatch('m1', ['Sahil', 'Mia', 'Noor'], 1)
    await rpc(db, 'leave_match_player', { p_authority_match_id: 'm1', p_display_name: 'Noor' })
    await rpc(db, 'offer_match_extension', { p_authority_match_id: 'm1', p_sequence: 1, p_proposed_best_of: 3 })
    await expect(rpc(db, 'vote_match_extension', { p_authority_match_id: 'm1', p_sequence: 1, p_player_name: 'Noor', p_accepted: true }))
      .rejects.toThrow(/current match participants/)
    expect(await rpc(db, 'vote_match_extension', { p_authority_match_id: 'm1', p_sequence: 1, p_player_name: 'Mia', p_accepted: false })).toBe('declined')
  })
})

describe('completing a match', () => {
  it('records match wins and losses, including players who left', async () => {
    await startMatch('m1', ['Sahil', 'Mia', 'Noor'], 1)
    await rpc(db, 'leave_match_player', { p_authority_match_id: 'm1', p_display_name: 'Noor' })
    await rpc(db, 'complete_tracked_match', { p_authority_match_id: 'm1', p_winner_name: 'Mia' })
    await rpc(db, 'complete_tracked_match', { p_authority_match_id: 'm1', p_winner_name: 'Mia' })
    await expect(rpc(db, 'complete_tracked_match', { p_authority_match_id: 'm1', p_winner_name: 'Sahil' })).rejects.toThrow()
    const mia = await rivalry('Mia')
    expect(mia.map((row) => [row.opponent_name, row.match_wins])).toEqual([['Noor', 1], ['Sahil', 1]])
    await expect(rpc(db, 'add_match_player', { p_authority_match_id: 'm1', p_display_name: 'Ari', p_seat: 3 })).rejects.toThrow(/completed/)
  })
})
