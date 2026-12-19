import { describe, expect, it } from 'vitest'
import { createSeededRng } from '../../shared/engine/cards'
import type { PlayerId } from '../../shared/engine/types'
import type { ClientCommand } from '../../shared/protocol'
import { AUTO_START_DELAY_MS, parseClientCommand } from '../../shared/protocol'
import { createSeries } from '../../shared/engine/series'
import {
  addPlayer,
  applyClientCommand,
  applyConnectionChange,
  canAutoStart,
  createRoom,
  runAutoStart,
  snapshotFor,
  type CoreContext,
} from './room-core'
import type { StoredPlayer, StoredRoom } from './types'

type StateCommand = Exclude<ClientCommand, { type: 'sync' } | { type: 'heartbeat' }>
type CommandInput = StateCommand extends infer C ? C extends StateCommand ? Omit<C, 'commandId'> : never : never

let counter = 0
const player = (id: string): StoredPlayer => ({
  id,
  name: id.toUpperCase(),
  normalizedName: id,
  ready: false,
  joinedAt: new Date(0).toISOString(),
  resumeToken: `token-${id}`,
  skipWhileAway: false,
})

const ctx = (connected: PlayerId[]): CoreContext => ({ connected: new Set(connected), rng: createSeededRng(11) })

function send(room: StoredRoom, actorId: PlayerId, command: CommandInput, connected: PlayerId[]) {
  counter += 1
  return applyClientCommand(room, actorId, { ...command, commandId: `c${counter}` } as StateCommand, ctx(connected))
}

function ok(room: StoredRoom, actorId: PlayerId, command: CommandInput, connected: PlayerId[]) {
  const result = send(room, actorId, command, connected)
  if (!result.ok) throw new Error(`${command.type} failed: ${result.code} ${result.message}`)
  return result.events
}

/** A three-player room with a game in progress. */
function startedRoom(ids = ['a', 'b', 'c']): StoredRoom {
  const room = createRoom('TESTROOM', player(ids[0]))
  for (const id of ids.slice(1)) addPlayer(room, player(id))
  for (const id of ids) ok(room, id, { type: 'room.set-ready', ready: true }, ids)
  ok(room, ids[0], { type: 'room.start-game' }, ids)
  return room
}

describe('lobby', () => {
  it('caps rooms at six players and blocks joining mid-game', () => {
    const room = createRoom('R', player('p0'))
    for (let index = 1; index < 6; index += 1) expect(addPlayer(room, player(`p${index}`)).ok).toBe(true)
    expect(addPlayer(room, player('p6'))).toMatchObject({ ok: false, code: 'ROOM_FULL' })
    const playing = startedRoom()
    expect(addPlayer(playing, player('late'))).toMatchObject({ ok: false, code: 'GAME_IN_PROGRESS' })
  })

  it('lets only the host change settings and start', () => {
    const room = createRoom('R', player('a'))
    addPlayer(room, player('b'))
    expect(send(room, 'b', { type: 'room.update-settings', settings: { handSize: 6, deckCount: 1 } }, ['a', 'b'])).toMatchObject({ code: 'NOT_HOST' })
    expect(send(room, 'a', { type: 'room.update-settings', settings: { handSize: 5, deckCount: 1 } }, ['a', 'b'])).toMatchObject({ code: 'INVALID_SETTINGS' })
    ok(room, 'a', { type: 'room.update-settings', settings: { handSize: 6, deckCount: 1 } }, ['a', 'b'])
    expect(room.settings.handSize).toBe(6)
    expect(send(room, 'b', { type: 'room.start-game' }, ['a', 'b'])).toMatchObject({ code: 'NOT_HOST' })
  })

  it('requires every player to be connected and ready', () => {
    const room = createRoom('R', player('a'))
    addPlayer(room, player('b'))
    ok(room, 'a', { type: 'room.set-ready', ready: true }, ['a', 'b'])
    expect(send(room, 'a', { type: 'room.start-game' }, ['a', 'b'])).toMatchObject({ code: 'PLAYERS_NOT_READY' })
    ok(room, 'b', { type: 'room.set-ready', ready: true }, ['a', 'b'])
    expect(send(room, 'a', { type: 'room.start-game' }, ['a'])).toMatchObject({ code: 'PLAYERS_NOT_READY' })
  })

  it('rejects a start when the decks cannot cover every hand', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const room = createRoom('R', player('a'))
    for (const id of ids.slice(1)) addPlayer(room, player(id))
    ok(room, 'a', { type: 'room.update-settings', settings: { handSize: 8, deckCount: 1 } }, ids)
    for (const id of ids) ok(room, id, { type: 'room.set-ready', ready: true }, ids)
    expect(send(room, 'a', { type: 'room.start-game' }, ids)).toMatchObject({ code: 'INVALID_SETTINGS' })
  })
})

describe('leaving and removing players', () => {
  it('lets the host remove another player in the lobby', () => {
    const room = createRoom('R', player('a'))
    addPlayer(room, player('b'))
    addPlayer(room, player('c'))
    expect(send(room, 'b', { type: 'room.remove-player', playerId: 'c' }, ['a', 'b', 'c'])).toMatchObject({ code: 'NOT_HOST' })
    expect(send(room, 'a', { type: 'room.remove-player', playerId: 'a' }, ['a', 'b', 'c'])).toMatchObject({ code: 'INVALID_TARGET' })
    const events = ok(room, 'a', { type: 'room.remove-player', playerId: 'c' }, ['a', 'b', 'c'])
    expect(room.players.map((candidate) => candidate.id)).toEqual(['a', 'b'])
    expect(events).toContainEqual({ audience: 'all', type: 'player-left', playerId: 'c', removedByHost: true })
  })

  it('passes the host role on when the host leaves', () => {
    const room = createRoom('R', player('a'))
    addPlayer(room, player('b'))
    addPlayer(room, player('c'))
    ok(room, 'a', { type: 'room.leave' }, ['a', 'c'])
    expect(room.players.map((candidate) => candidate.id)).toEqual(['b', 'c'])
    expect(room.hostPlayerId).toBe('c')
  })

  it('blocks leaving or removal mid-game but allows it once the game ends', () => {
    const room = startedRoom()
    expect(send(room, 'b', { type: 'room.leave' }, ['a', 'b', 'c'])).toMatchObject({ code: 'INVALID_PHASE' })
    expect(send(room, 'a', { type: 'room.remove-player', playerId: 'b' }, ['a', 'b', 'c'])).toMatchObject({ code: 'INVALID_PHASE' })
    room.phase = 'round-ended'
    ok(room, 'b', { type: 'room.leave' }, ['a', 'b', 'c'])
    expect(room.players.map((candidate) => candidate.id)).toEqual(['a', 'c'])
  })
})

describe('starting a game', () => {
  it('deals, uses a high-card draw for game 1, and resets ready flags', () => {
    const room = startedRoom()
    expect(room.phase).toBe('playing')
    expect(room.gameNumber).toBe(1)
    expect(room.game?.seatOrder).toEqual(['a', 'b', 'c'])
    expect(room.firstPlayerDraw?.winnerId).toBe(room.game?.round.currentPlayerId)
    expect(room.players.every((candidate) => !candidate.ready)).toBe(true)
  })
})

describe('game actions', () => {
  it('takes the actor from the socket, not the message', () => {
    const room = startedRoom()
    const current = room.game!.round.currentPlayerId!
    const other = room.game!.seatOrder.find((id) => id !== current)!
    expect(send(room, other, { type: 'game.action', action: { type: 'draw-deck' } }, ['a', 'b', 'c'])).toMatchObject({ code: 'NOT_YOUR_TURN' })
    ok(room, current, { type: 'game.action', action: { type: 'draw-deck' } }, ['a', 'b', 'c'])
  })

  it('sends each player only their own private events and views', () => {
    const room = startedRoom()
    const current = room.game!.round.currentPlayerId!
    const other = room.game!.seatOrder.find((id) => id !== current)!
    const events = ok(room, current, { type: 'game.action', action: { type: 'draw-deck' } }, ['a', 'b', 'c'])
    expect(events.some((event) => event.type === 'held-card' && event.audience === current)).toBe(true)
    expect(snapshotFor(room, current, new Set()).game?.held?.card).not.toBeNull()
    expect(snapshotFor(room, other, new Set()).game?.held?.card).toBeNull()
    const publicJson = JSON.stringify(snapshotFor(room, null, new Set()))
    for (const id of room.game!.seatOrder) {
      for (const slot of room.game!.players[id].slots) expect(publicJson).not.toContain(`"${slot.card!.id}"`)
    }
  })

  it('moves to round-ended and records winners when the game is scored', () => {
    const room = startedRoom(['a', 'b'])
    const all = ['a', 'b']
    const first = room.game!.round.currentPlayerId!
    const second = first === 'a' ? 'b' : 'a'
    ok(room, first, { type: 'game.action', action: { type: 'call-cambio' } }, all)
    ok(room, second, { type: 'game.action', action: { type: 'draw-deck' } }, all)
    const held = room.game!.turn.held!.card
    const action = held.value === '7' || held.value === '8' || held.value === '9' || held.value === '10' || held.value === 'Q' || (held.value === 'K' && (held.suit === '♠' || held.suit === '♣'))
      ? [{ type: 'discard-held' } as const, { type: 'skip-power' } as const]
      : [{ type: 'discard-held' } as const]
    for (const step of action) ok(room, second, { type: 'game.action', action: step }, all)
    ok(room, second, { type: 'game.action', action: { type: 'mark-done' } }, all)
    expect(room.phase).toBe('round-ended')
    expect(room.previousWinnerIds).toEqual(room.game!.result!.score.winnerIds)
    expect(addPlayer(room, player('late')).ok).toBe(true)
  })
})

describe('disconnects', () => {
  it('passes the host role to the next connected player clockwise', () => {
    const room = startedRoom()
    const events = applyConnectionChange(room, 'a', false, ctx(['c']))
    expect(room.hostPlayerId).toBe('c')
    expect(events.some((event) => event.type === 'host-changed')).toBe(true)
  })

  it('only allows host decisions for disconnected players', () => {
    const room = startedRoom()
    const current = room.game!.round.currentPlayerId!
    const host = current === 'a' ? 'b' : 'a'
    room.hostPlayerId = host
    expect(send(room, host, { type: 'host.decide', decision: 'forfeit-turn', playerId: current }, ['a', 'b', 'c'])).toMatchObject({ code: 'PLAYER_CONNECTED' })
    const connected = ['a', 'b', 'c'].filter((id) => id !== current)
    ok(room, host, { type: 'host.decide', decision: 'forfeit-turn', playerId: current }, connected)
    expect(room.game!.round.currentPlayerId).not.toBe(current)
  })

  it('skip-while-away forfeits that player’s turns until they reconnect', () => {
    const room = startedRoom()
    const away = room.game!.round.currentPlayerId!
    const host = away === 'a' ? 'b' : 'a'
    room.hostPlayerId = host
    const connected = ['a', 'b', 'c'].filter((id) => id !== away)
    const events = ok(room, host, { type: 'host.decide', decision: 'skip-while-away', playerId: away }, connected)
    expect(events.some((event) => event.type === 'turn-forfeited')).toBe(true)
    expect(room.game!.round.currentPlayerId).not.toBe(away)

    applyConnectionChange(room, away, true, ctx(['a', 'b', 'c']))
    expect(room.players.find((candidate) => candidate.id === away)?.skipWhileAway).toBe(false)
  })

  it('removes a disconnected player at the host’s request', () => {
    const room = startedRoom()
    ok(room, 'a', { type: 'host.decide', decision: 'remove', playerId: 'c' }, ['a', 'b'])
    expect(room.game!.seatOrder).toEqual(['a', 'b'])
    expect(room.players.map((candidate) => candidate.id)).toEqual(['a', 'b', 'c'])
  })

  it('counts disconnected players as done in the Done window', () => {
    const room = startedRoom()
    const all = ['a', 'b', 'c']
    const first = room.game!.round.currentPlayerId!
    room.game!.drawPile.unshift(...['2', '3'].map((value, index) => ({ id: `x${index}`, value: value as '2' | '3', suit: '♣' as const })))
    ok(room, first, { type: 'game.action', action: { type: 'call-cambio' } }, all)
    for (let turn = 0; turn < 2; turn += 1) {
      const current = room.game!.round.currentPlayerId!
      ok(room, current, { type: 'game.action', action: { type: 'draw-deck' } }, all)
      ok(room, current, { type: 'game.action', action: { type: 'discard-held' } }, all)
    }
    expect(room.game!.round.phase).toBe('ended')
    const [stayer, leaver] = all.filter((id) => id !== first)
    applyConnectionChange(room, leaver, false, ctx([first, stayer]))
    expect(room.game!.players[leaver].done).toBe(true)
    expect(room.phase).toBe('playing')
    ok(room, stayer, { type: 'game.action', action: { type: 'mark-done' } }, [first, stayer])
    expect(room.phase).toBe('round-ended')
  })
})

describe('auto-deal', () => {
  const at = (connected: PlayerId[], now: number): CoreContext => ({ connected: new Set(connected), rng: createSeededRng(11), now })
  const sendAt = (room: StoredRoom, actorId: PlayerId, command: CommandInput, connected: PlayerId[], now: number) => {
    counter += 1
    const result = applyClientCommand(room, actorId, { ...command, commandId: `c${counter}` } as StateCommand, at(connected, now))
    if (!result.ok) throw new Error(`${command.type} failed: ${result.code} ${result.message}`)
  }
  /** A lobby where everyone but the last player has readied up. */
  function almostReady(ids = ['a', 'b', 'c']): StoredRoom {
    const room = createRoom('R', player(ids[0]))
    for (const id of ids.slice(1)) addPlayer(room, player(id))
    for (const id of ids.slice(0, -1)) sendAt(room, id, { type: 'room.set-ready', ready: true }, ids, 0)
    return room
  }
  const all = ['a', 'b', 'c']

  it('starts a countdown once everyone is connected and ready, and shows it in the snapshot', () => {
    const room = almostReady()
    expect(room.autoStartAt).toBeNull()
    sendAt(room, 'c', { type: 'room.set-ready', ready: true }, all, 1000)
    expect(room.autoStartAt).toBe(1000 + AUTO_START_DELAY_MS)
    expect(snapshotFor(room, 'a', new Set(all)).autoStartAt).toBe(1000 + AUTO_START_DELAY_MS)
    // Readying again does not push the deal back.
    sendAt(room, 'a', { type: 'room.set-ready', ready: true }, all, 2000)
    expect(room.autoStartAt).toBe(1000 + AUTO_START_DELAY_MS)
  })

  it('cancels when someone un-readies, disconnects, or joins', () => {
    const room = almostReady()
    sendAt(room, 'c', { type: 'room.set-ready', ready: true }, all, 0)
    sendAt(room, 'b', { type: 'room.set-ready', ready: false }, all, 500)
    expect(room.autoStartAt).toBeNull()

    sendAt(room, 'b', { type: 'room.set-ready', ready: true }, all, 600)
    expect(room.autoStartAt).toBe(600 + AUTO_START_DELAY_MS)
    applyConnectionChange(room, 'b', false, at(['a', 'c'], 700))
    expect(room.autoStartAt).toBeNull()
    applyConnectionChange(room, 'b', true, at(all, 800))
    expect(room.autoStartAt).toBe(800 + AUTO_START_DELAY_MS)

    addPlayer(room, player('d'))
    expect(room.autoStartAt).toBeNull()
  })

  it('restarts the countdown when settings, series length, or players change', () => {
    const room = almostReady()
    sendAt(room, 'c', { type: 'room.set-ready', ready: true }, all, 0)
    sendAt(room, 'a', { type: 'room.update-settings', settings: { handSize: 6, deckCount: 1 } }, all, 1000)
    expect(room.autoStartAt).toBe(1000 + AUTO_START_DELAY_MS)
    sendAt(room, 'a', { type: 'series.set-best-of', bestOf: 5 }, all, 2000)
    expect(room.autoStartAt).toBe(2000 + AUTO_START_DELAY_MS)
    sendAt(room, 'c', { type: 'room.leave' }, all, 2500)
    expect(room.autoStartAt).toBe(2500 + AUTO_START_DELAY_MS)
  })

  it('only counts down when the host’s start would succeed', () => {
    const solo = createRoom('R', player('a'))
    sendAt(solo, 'a', { type: 'room.set-ready', ready: true }, ['a'], 0)
    expect(solo.autoStartAt).toBeNull()

    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const crowded = almostReady(ids)
    sendAt(crowded, 'a', { type: 'room.update-settings', settings: { handSize: 8, deckCount: 1 } }, ids, 0)
    sendAt(crowded, 'f', { type: 'room.set-ready', ready: true }, ids, 0)
    expect(canAutoStart(crowded, new Set(ids))).toBe(false)
    expect(crowded.autoStartAt).toBeNull()

    const pending = almostReady()
    pending.series = { ...createSeries(1, all, 3), status: 'extension-pending', leaderIds: ['a'] }
    sendAt(pending, 'c', { type: 'room.set-ready', ready: true }, all, 0)
    expect(pending.autoStartAt).toBeNull()
  })

  it('says who a series decision is waiting on, then counts down once it is settled', () => {
    const room = almostReady()
    room.series = {
      ...createSeries(1, all, 1),
      wins: { a: 1, b: 0, c: 0 },
      gamesPlayed: 1,
      status: 'extension-pending',
      leaderIds: ['a'],
      changeSequence: 1,
      extension: { sequence: 1, proposedBestOf: null, votes: {} },
    }
    sendAt(room, 'c', { type: 'room.set-ready', ready: true }, all, 0)
    expect(send(room, 'a', { type: 'room.start-game' }, all)).toMatchObject({
      code: 'SERIES_DECISION_PENDING',
      message: 'Someone reached the series target. Waiting for A to extend or end the series.',
    })
    sendAt(room, 'a', { type: 'series.propose-extension', bestOf: 3 }, all, 100)
    expect(send(room, 'a', { type: 'room.start-game' }, all)).toMatchObject({ message: 'Waiting for B, C to vote on extending to best of 3.' })
    sendAt(room, 'b', { type: 'series.vote', accept: true }, all, 200)
    expect(room.autoStartAt).toBeNull()
    sendAt(room, 'c', { type: 'series.vote', accept: true }, all, 300)
    expect(room.series.status).toBe('active')
    expect(room.autoStartAt).toBe(300 + AUTO_START_DELAY_MS)
  })

  it('deals exactly once when the countdown is due', () => {
    const room = almostReady()
    sendAt(room, 'c', { type: 'room.set-ready', ready: true }, all, 0)
    expect(runAutoStart(room, at(all, AUTO_START_DELAY_MS - 1))).toBeNull()
    expect(room.phase).toBe('lobby')

    const result = runAutoStart(room, at(all, AUTO_START_DELAY_MS))
    expect(result).toMatchObject({ ok: true })
    expect(room.phase).toBe('playing')
    expect(room.gameNumber).toBe(1)
    expect(room.autoStartAt).toBeNull()
    // A second (stale or duplicate) alarm finds nothing to do.
    expect(runAutoStart(room, at(all, AUTO_START_DELAY_MS + 10))).toBeNull()
    expect(room.gameNumber).toBe(1)
  })

  it('lets the host deal manually, after which the countdown does nothing', () => {
    const room = almostReady()
    sendAt(room, 'c', { type: 'room.set-ready', ready: true }, all, 0)
    sendAt(room, 'a', { type: 'room.start-game' }, all, 1000)
    expect(room.gameNumber).toBe(1)
    expect(room.autoStartAt).toBeNull()
    expect(runAutoStart(room, at(all, AUTO_START_DELAY_MS))).toBeNull()
    expect(room.gameNumber).toBe(1)
  })

  it('re-checks the start rules when the countdown fires', () => {
    const room = almostReady()
    sendAt(room, 'c', { type: 'room.set-ready', ready: true }, all, 0)
    // Someone dropped without the change reaching the room rules yet.
    expect(runAutoStart(room, at(['a', 'b'], AUTO_START_DELAY_MS))).toMatchObject({ ok: false, code: 'PLAYERS_NOT_READY' })
    expect(room.phase).toBe('lobby')
    expect(room.autoStartAt).toBeNull()
  })
})

describe('room codes', () => {
  it('generates four consonants and normalizes typed codes', async () => {
    const { createRoomCode, normalizeRoomCode } = await import('./utils')
    for (let index = 0; index < 200; index += 1) expect(createRoomCode()).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}$/)
    expect(normalizeRoomCode(' bk-qz ')).toBe('BKQZ')
    expect(normalizeRoomCode('BKQ')).toBeNull()
    expect(normalizeRoomCode('BKQZT')).toBeNull()
    expect(normalizeRoomCode('MINTFOX')).toBeNull()
  })
})

describe('protocol parsing', () => {
  it('rebuilds actions from untrusted JSON and drops unknown fields', () => {
    const parsed = parseClientCommand(JSON.stringify({
      type: 'game.action',
      commandId: 'x',
      action: { type: 'match', windowId: 3, target: { playerId: 'b', slotId: 's1', card: 'AS' }, actorId: 'evil' },
    }))
    expect(parsed).toEqual({ type: 'game.action', commandId: 'x', action: { type: 'match', windowId: 3, target: { playerId: 'b', slotId: 's1' } } })
  })

  it('rejects malformed commands', () => {
    expect(parseClientCommand('not json')).toBeNull()
    expect(parseClientCommand(JSON.stringify({ type: 'game.action', commandId: 'x', action: { type: 'swap-held' } }))).toBeNull()
    expect(parseClientCommand(JSON.stringify({ type: 'game.action', commandId: 'x', action: { type: 'hack' } }))).toBeNull()
    // Taking the discard is not a move in these house rules.
    expect(parseClientCommand(JSON.stringify({ type: 'game.action', commandId: 'x', action: { type: 'take-discard' } }))).toBeNull()
    expect(parseClientCommand(JSON.stringify({ type: 'host.decide', commandId: 'x', decision: 'win', playerId: 'a' }))).toBeNull()
  })
})
