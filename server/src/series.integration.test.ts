/**
 * Plays whole series through the room rules with tracking on, then replays the
 * queued database calls into a real (in-memory) Postgres with our migrations.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { createSeededRng, type Card } from '../../shared/engine/cards'
import type { PlayerId } from '../../shared/engine/types'
import type { ClientCommand } from '../../shared/protocol'
import { createTrackingDb, rpc } from '../../supabase/tests/db'
import { addPlayer, applyClientCommand, applyConnectionChange, createRoom, runAutoStart, snapshotFor } from './room-core'
import { deliver } from './tracking'
import type { StoredPlayer, StoredRoom } from './types'

type StateCommand = Exclude<ClientCommand, { type: 'sync' } | { type: 'heartbeat' }>
type CommandInput = StateCommand extends infer C ? C extends StateCommand ? Omit<C, 'commandId'> : never : never

const NAMES: Record<string, string> = { a: 'Sahil', b: 'Mia', c: 'Noor', d: 'Jamie' }
const player = (id: string): StoredPlayer => ({
  id, name: NAMES[id], normalizedName: NAMES[id].toLowerCase(), ready: false, joinedAt: '', resumeToken: id, skipWhileAway: false,
})
let counter = 0
let connected: PlayerId[] = []
const rng = createSeededRng(5)

function ok(room: StoredRoom, actorId: PlayerId, command: CommandInput) {
  counter += 1
  const result = applyClientCommand(room, actorId, { ...command, commandId: `c${counter}` } as StateCommand, { connected: new Set(connected), rng })
  if (!result.ok) throw new Error(`${command.type} by ${actorId} failed: ${result.code} ${result.message}`)
  return result.events
}
function fails(room: StoredRoom, actorId: PlayerId, command: CommandInput) {
  counter += 1
  const result = applyClientCommand(room, actorId, { ...command, commandId: `c${counter}` } as StateCommand, { connected: new Set(connected), rng })
  return result.ok ? null : result.code
}

const card = (value: Card['value'], index: number): Card => ({ id: `fixed-${value}-${index}-${counter}`, value, suit: '♠' })

/** Plays one game in which exactly `winners` finish with the lowest score. */
function playGame(room: StoredRoom, winners: PlayerId[]) {
  for (const id of room.players.map((p) => p.id)) ok(room, id, { type: 'room.set-ready', ready: true })
  ok(room, room.hostPlayerId, { type: 'room.start-game' })
  finishGame(room, winners)
}

/** Plays the dealt game to the end so that exactly `winners` finish with the lowest score. */
function finishGame(room: StoredRoom, winners: PlayerId[]) {
  const game = room.game!
  for (const id of game.seatOrder) {
    game.players[id].slots.forEach((slot, index) => { slot.card = card(winners.includes(id) ? 'A' : 'Q', index) })
  }
  // Low cards on the deck so nobody triggers a power during final turns.
  game.drawPile.unshift(...Array.from({ length: 10 }, (_, index) => card('2', 100 + index)))
  // A tied winner can't be the caller (a tie makes the caller lose), so pass turns until the caller is safe.
  while (winners.length > 1 && winners.includes(room.game!.round.currentPlayerId!)) {
    const current = room.game!.round.currentPlayerId!
    ok(room, current, { type: 'game.action', action: { type: 'draw-deck' } })
    ok(room, current, { type: 'game.action', action: { type: 'discard-held' } })
  }
  ok(room, room.game!.round.currentPlayerId!, { type: 'game.action', action: { type: 'call-cambio' } })
  while (room.game!.round.currentPlayerId) {
    const current = room.game!.round.currentPlayerId
    ok(room, current, { type: 'game.action', action: { type: 'draw-deck' } })
    ok(room, current, { type: 'game.action', action: { type: 'discard-held' } })
  }
  for (const id of room.game!.seatOrder) if (id !== room.game!.round.callerId) ok(room, id, { type: 'game.action', action: { type: 'mark-done' } })
  expect(room.phase).toBe('round-ended')
  expect([...room.game!.result!.score.winnerIds].sort()).toEqual([...winners].sort())
}

function newRoom(ids: string[]): StoredRoom {
  const room = createRoom('TEST', player(ids[0]), { instanceId: 'abc123', trackingEnabled: true })
  for (const id of ids.slice(1)) addPlayer(room, player(id))
  connected = [...ids]
  return room
}

let db: PGlite
async function flush(room: StoredRoom) {
  const fakeFetch = (async (url: string, init: RequestInit) => {
    const fn = url.split('/rpc/')[1]
    try {
      await rpc(db, fn, JSON.parse(init.body as string))
      return new Response('null', { status: 200 })
    } catch (error) {
      return new Response(String(error), { status: 400 })
    }
  }) as unknown as typeof fetch
  while (room.outbox.length) {
    const call = room.outbox.shift()!
    const result = await deliver({ url: 'https://db', serviceKey: 'sb_secret_test' }, call, fakeFetch)
    if (!result.ok) throw new Error(`${call.fn} failed: ${result.message}`)
  }
}
const query = async <T,>(sql: string) => (await db.query<T>(sql)).rows

beforeEach(async () => {
  db = await createTrackingDb()
})

describe('series through the room', () => {
  it('plays a best-of-3 to completion and records everything', async () => {
    const room = newRoom(['a', 'b', 'c'])
    playGame(room, ['b'])
    playGame(room, ['a'])
    expect(room.series).toMatchObject({ status: 'active', wins: { a: 1, b: 1, c: 0 } })
    playGame(room, ['b'])
    expect(room.series).toMatchObject({ status: 'extension-pending', leaderIds: ['b'] })
    expect(fails(room, 'a', { type: 'room.start-game' })).toBe('SERIES_DECISION_PENDING')
    ok(room, 'a', { type: 'series.end' })
    expect(room.series).toMatchObject({ status: 'complete', winnerId: 'b' })
    await flush(room)

    expect(await query('select status, current_best_of, authority_match_id from public.matches')).toEqual([
      { status: 'complete', current_best_of: 3, authority_match_id: 'TEST-abc123-s1' },
    ])
    expect(await query<{ n: number }>('select count(*)::int as n from public.games')).toEqual([{ n: 3 }])
    const mia = (await db.query<Record<string, unknown>>(`select * from public.get_rivalry_summary('Mia')`)).rows
    expect(mia.map((row) => [row.opponent_name, row.game_wins, row.game_losses, row.match_wins])).toEqual([
      ['Noor', 2, 0, 1],
      ['Sahil', 2, 1, 1],
    ])

    // The next game starts series 2 with the room's best-of.
    playGame(room, ['c'])
    expect(room.series).toMatchObject({ number: 2, gamesPlayed: 1, wins: { c: 1 } })
    await flush(room)
    expect(await query<{ n: number }>('select count(*)::int as n from public.matches')).toEqual([{ n: 2 }])
  })

  it('extends on unanimous votes, including a player who joins mid-series', async () => {
    const room = newRoom(['a', 'b'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['a'])
    expect(room.series?.status).toBe('extension-pending')
    expect(fails(room, 'b', { type: 'series.propose-extension', bestOf: 3 })).toBe('NOT_HOST')
    ok(room, 'a', { type: 'series.propose-extension', bestOf: 3 })
    ok(room, 'b', { type: 'series.vote', accept: true })
    expect(room.series).toMatchObject({ status: 'active', bestOf: 3, targetWins: 2 })
    expect(room.bestOf).toBe(1)

    addPlayer(room, player('c'))
    connected.push('c')
    playGame(room, ['c'])
    expect(room.series?.wins).toEqual({ a: 1, b: 0, c: 1 })
    await flush(room)
    expect(await query('select status, current_best_of from public.matches')).toEqual([{ status: 'active', current_best_of: 3 }])
    expect(await query<{ n: number }>('select count(*)::int as n from public.match_players')).toEqual([{ n: 3 }])
  })

  it('a single "no" ends the series', async () => {
    const room = newRoom(['a', 'b', 'c'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['c'])
    ok(room, 'a', { type: 'series.propose-extension', bestOf: 3 })
    ok(room, 'b', { type: 'series.vote', accept: false })
    expect(room.series).toMatchObject({ status: 'complete', winnerId: 'c' })
    await flush(room)
    expect(await query('select m.status, p.display_name as winner from public.matches m join public.players p on p.id = m.winner_player_id'))
      .toEqual([{ status: 'complete', winner: 'Noor' }])
  })

  it('goes to a tiebreak when two players reach the target together', async () => {
    const room = newRoom(['a', 'b', 'c'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['a', 'b'])
    expect(room.series).toMatchObject({ status: 'tiebreak', leaderIds: ['a', 'b'] })
    playGame(room, ['c'])
    expect(room.series?.status).toBe('tiebreak')
    playGame(room, ['b'])
    expect(room.series).toMatchObject({ status: 'extension-pending', leaderIds: ['b'] })
    await flush(room)
  })

  it('records a removed player as a loss with their hand score and drops them from the series', async () => {
    const room = newRoom(['a', 'b', 'c'])
    for (const id of ['a', 'b', 'c']) ok(room, id, { type: 'room.set-ready', ready: true })
    ok(room, 'a', { type: 'room.start-game' })
    const removed = room.game!.seatOrder.find((id) => id !== room.game!.round.currentPlayerId && id !== room.hostPlayerId)!
    connected = connected.filter((id) => id !== removed)
    applyConnectionChange(room, removed, false, { connected: new Set(connected), rng })
    ok(room, room.hostPlayerId, { type: 'host.decide', decision: 'remove', playerId: removed })
    expect(room.series?.playerIds).not.toContain(removed)

    ok(room, room.game!.round.currentPlayerId!, { type: 'game.action', action: { type: 'call-cambio' } })
    while (room.game!.round.currentPlayerId) {
      const current = room.game!.round.currentPlayerId
      ok(room, current, { type: 'game.action', action: { type: 'draw-deck' } })
      ok(room, current, { type: 'game.action', action: { type: 'discard-held' } })
      if (room.game!.turn.power) ok(room, current, { type: 'game.action', action: { type: 'skip-power' } })
    }
    for (const id of room.game!.seatOrder) if (id !== room.game!.round.callerId && !room.game!.players[id].done) ok(room, id, { type: 'game.action', action: { type: 'mark-done' } })
    expect(room.phase).toBe('round-ended')
    await flush(room)

    const rows = await query<{ display_name: string; is_winner: boolean; final_card_count: number }>(
      `select p.display_name, gp.is_winner, gp.final_card_count from public.game_players gp join public.players p on p.id = gp.player_id`,
    )
    expect(rows).toHaveLength(3)
    expect(rows.find((row) => row.display_name === NAMES[removed])).toMatchObject({ is_winner: false, final_card_count: 4 })
    expect(await query(`select left_at is not null as left from public.match_players mp join public.players p on p.id = mp.player_id where p.display_name = '${NAMES[removed]}'`))
      .toEqual([{ left: true }])
  })
})

describe('dealing the next game after a series decision', () => {
  const readyAll = (room: StoredRoom) => {
    for (const p of room.players) ok(room, p.id, { type: 'room.set-ready', ready: true })
  }
  /** Fires the auto-deal as if its alarm went off on time. */
  const fireCountdown = (room: StoredRoom) => {
    expect(room.autoStartAt).not.toBeNull()
    return runAutoStart(room, { connected: new Set(connected), rng, now: room.autoStartAt! })
  }
  const extensionRows = () => query<{ sequence: number; proposed_best_of: number; status: string }>(
    'select sequence, proposed_best_of, status from public.match_extensions',
  )

  // Playtest bug: the host proposed, the other player said yes, both readied, and nothing would deal.
  it('counts the host’s proposal as their yes, so one more yes extends and auto-deals', async () => {
    const room = newRoom(['a', 'b'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['a'])
    ok(room, 'b', { type: 'room.set-ready', ready: true })
    ok(room, 'a', { type: 'series.propose-extension', bestOf: 3 })
    expect(room.series?.extension?.votes).toEqual({ a: true })
    expect(fails(room, 'a', { type: 'series.vote', accept: true })).toBe('ALREADY_VOTED')
    ok(room, 'a', { type: 'room.set-ready', ready: true })
    expect(room.autoStartAt).toBeNull()

    ok(room, 'b', { type: 'series.vote', accept: true })
    expect(room.series).toMatchObject({ status: 'active', bestOf: 3, targetWins: 2 })
    expect(snapshotFor(room, 'a', new Set(connected)).autoStartAt).toBe(room.autoStartAt)
    expect(fireCountdown(room)).toMatchObject({ ok: true })
    expect(room).toMatchObject({ phase: 'playing', gameNumber: 2 })
    expect(room.series).toMatchObject({ number: 1, bestOf: 3 })

    await flush(room)
    expect(await extensionRows()).toEqual([{ sequence: 1, proposed_best_of: 3, status: 'accepted' }])
    expect(await query('select status, current_best_of from public.matches')).toEqual([{ status: 'active', current_best_of: 3 }])
  })

  it('lets the host deal by hand once everyone is ready after an extension', () => {
    const room = newRoom(['a', 'b'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['b'])
    ok(room, 'a', { type: 'series.propose-extension', bestOf: 3 })
    ok(room, 'b', { type: 'series.vote', accept: true })
    readyAll(room)
    ok(room, 'a', { type: 'room.start-game' })
    expect(room).toMatchObject({ phase: 'playing', gameNumber: 2, autoStartAt: null })
  })

  it('still waits for every other player’s vote', async () => {
    const room = newRoom(['a', 'b', 'c'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['c'])
    readyAll(room)
    ok(room, 'a', { type: 'series.propose-extension', bestOf: 3 })
    ok(room, 'c', { type: 'series.vote', accept: true })
    expect(room.series?.status).toBe('extension-pending')
    expect(room.autoStartAt).toBeNull()
    ok(room, 'b', { type: 'series.vote', accept: true })
    expect(room.series?.status).toBe('active')
    expect(fireCountdown(room)).toMatchObject({ ok: true })
    await flush(room)
    expect(await extensionRows()).toEqual([{ sequence: 1, proposed_best_of: 3, status: 'accepted' }])
  })

  it('extends at once when the host is the only other series player left', async () => {
    const room = newRoom(['a', 'b', 'c'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['a'])
    ok(room, 'c', { type: 'room.leave' })
    connected = ['a', 'b']
    ok(room, 'b', { type: 'room.leave' })
    connected = ['a']
    ok(room, 'a', { type: 'series.propose-extension', bestOf: 3 })
    expect(room.series).toMatchObject({ status: 'active', bestOf: 3, playerIds: ['a'] })
    await flush(room)
    expect(await extensionRows()).toEqual([{ sequence: 1, proposed_best_of: 3, status: 'accepted' }])
  })

  it('does not vote for a host who is not in the series', async () => {
    const room = newRoom(['a', 'b', 'c'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['c'])
    addPlayer(room, player('d'))
    // b and c are away when the host leaves, so the host role passes to d, who joined after the series began.
    connected = ['a', 'd']
    ok(room, 'a', { type: 'room.leave' })
    connected = ['d']
    expect(room.hostPlayerId).toBe('d')
    ok(room, 'd', { type: 'series.propose-extension', bestOf: 3 })
    expect(room.series?.extension?.votes).toEqual({})
    ok(room, 'b', { type: 'series.vote', accept: true })
    ok(room, 'c', { type: 'series.vote', accept: true })
    expect(room.series).toMatchObject({ status: 'active', bestOf: 3 })
    await flush(room)
  })

  it('auto-deals a new series after an extension is declined', () => {
    const room = newRoom(['a', 'b'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['a'])
    readyAll(room)
    ok(room, 'a', { type: 'series.propose-extension', bestOf: 3 })
    ok(room, 'b', { type: 'series.vote', accept: false })
    expect(room.series).toMatchObject({ status: 'complete', winnerId: 'a' })
    expect(fireCountdown(room)).toMatchObject({ ok: true })
    expect(room.series).toMatchObject({ number: 2, bestOf: 1, status: 'active' })
  })

  it('auto-deals a new series after the host ends the series', () => {
    const room = newRoom(['a', 'b'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['b'])
    readyAll(room)
    expect(room.autoStartAt).toBeNull()
    ok(room, 'a', { type: 'series.end' })
    expect(fireCountdown(room)).toMatchObject({ ok: true })
    expect(room.series).toMatchObject({ number: 2, status: 'active' })
  })

  it('auto-deals after a tiebreak is won and the series is extended', () => {
    const room = newRoom(['a', 'b', 'c'])
    ok(room, 'a', { type: 'series.set-best-of', bestOf: 1 })
    playGame(room, ['a', 'b'])
    expect(room.series?.status).toBe('tiebreak')
    // A tiebreak game deals like any other.
    readyAll(room)
    expect(fireCountdown(room)).toMatchObject({ ok: true })
    finishGame(room, ['b'])
    expect(room.series).toMatchObject({ status: 'extension-pending', leaderIds: ['b'] })
    readyAll(room)
    ok(room, 'a', { type: 'series.propose-extension', bestOf: 5 })
    ok(room, 'b', { type: 'series.vote', accept: true })
    ok(room, 'c', { type: 'series.vote', accept: true })
    expect(room.series).toMatchObject({ status: 'active', bestOf: 5, targetWins: 3 })
    expect(fireCountdown(room)).toMatchObject({ ok: true })
  })
})

describe('snapshots and tracking switch', () => {
  it('shows series standings and pending writes', () => {
    const room = newRoom(['a', 'b'])
    playGame(room, ['a'])
    const snapshot = snapshotFor(room, 'a', new Set(connected))
    expect(snapshot.series).toMatchObject({ bestOf: 3, targetWins: 2, standings: [{ playerId: 'a', wins: 1 }, { playerId: 'b', wins: 0 }] })
    expect(snapshot.tracking).toEqual({ enabled: true, pendingWrites: 2 })
  })

  it('queues nothing when the server has no database configured', () => {
    const room = createRoom('TEST', player('a'), { instanceId: 'x', trackingEnabled: false })
    addPlayer(room, player('b'))
    connected = ['a', 'b']
    playGame(room, ['b'])
    expect(room.outbox).toEqual([])
    expect(room.series?.wins.b).toBe(1)
  })
})
