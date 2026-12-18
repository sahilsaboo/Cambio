/**
 * Room rules: lobby, starting games, routing actions into the engine, host
 * decisions, and automatic handling of disconnected players.
 *
 * Pure apart from the injected RNG, with no Cloudflare APIs, so it can be
 * unit tested. The Durable Object in `room.ts` owns I/O and persistence.
 * Functions mutate the room in place only when they succeed.
 */

import type { Rng } from '../../shared/engine/cards'
import { applyGameCommand, gamePhase, isProtected } from '../../shared/engine/reducer'
import { chooseStartingPlayer, createGame, validateGameConfig } from '../../shared/engine/setup'
import { MAX_PLAYERS, MIN_PLAYERS, type GameCommand, type GameConfig, type PlayerId } from '../../shared/engine/types'
import { viewFor } from '../../shared/engine/view'
import {
  addSeriesPlayer,
  canPlayGame,
  changeBestOf,
  createSeries,
  DEFAULT_BEST_OF,
  endSeries,
  proposeExtension,
  recordSeriesGame,
  removeSeriesPlayer,
  SeriesError,
  validateBestOf,
  voteOnExtension,
  type SeriesState,
} from '../../shared/engine/series'
import { AUTO_START_DELAY_MS, type ClientCommand, type RoomEvent, type RoomSnapshot, type SeriesView } from '../../shared/protocol'
import {
  addPlayerCall,
  changeBestOfCall,
  completeMatchCall,
  leavePlayerCall,
  offerExtensionCall,
  recordGameCall,
  startMatchCall,
  trackingIds,
  voteCall,
  type TrackingCall,
} from './tracking'
import type { StoredPlayer, StoredRoom } from './types'

export const DEFAULT_SETTINGS: GameConfig = { handSize: 4, deckCount: 1 }

export interface CoreContext {
  connected: ReadonlySet<PlayerId>
  rng: Rng
  /** Epoch ms for auto-deal timing. Defaults to the wall clock. */
  now?: number
}


export type CoreResult = { ok: true; events: RoomEvent[] } | { ok: false; code: string; message: string }

const reject = (code: string, message: string): CoreResult => ({ ok: false, code, message })

export interface CreateRoomOptions {
  instanceId: string
  trackingEnabled: boolean
}

export function createRoom(roomCode: string, host: StoredPlayer, options: CreateRoomOptions = { instanceId: 'local', trackingEnabled: false }): StoredRoom {
  return {
    schemaVersion: 3,
    roomCode,
    instanceId: options.instanceId,
    phase: 'lobby',
    hostPlayerId: host.id,
    players: [host],
    settings: { ...DEFAULT_SETTINGS },
    sequence: 0,
    processedCommandIds: [],
    tickets: [],
    game: null,
    gameNumber: 0,
    previousWinnerIds: [],
    firstPlayerDraw: null,
    lastActivityAt: 0,
    names: { [host.id]: host.name },
    bestOf: DEFAULT_BEST_OF,
    series: null,
    seriesTracked: false,
    gameStartedAt: null,
    trackingEnabled: options.trackingEnabled,
    outbox: [],
    outboxCounter: 0,
    autoStartAt: null,
  }
}

// ---------------------------------------------------------------------------
// Result tracking

const nameOf = (room: StoredRoom) => (id: PlayerId) => room.names[id] ?? 'Unknown player'
const ids = (room: StoredRoom) => trackingIds(room.roomCode, room.instanceId)

function track(room: StoredRoom, call: Pick<TrackingCall, 'fn' | 'args'>): void {
  if (!room.trackingEnabled) return
  room.outboxCounter += 1
  room.outbox.push({ id: `${room.instanceId}-${room.outboxCounter}`, fn: call.fn, args: call.args, attempts: 0, notBefore: 0 })
}

/** Records a finished series in the database (only if the database knows about it). */
function trackCompletion(room: StoredRoom, series: SeriesState): void {
  if (room.seriesTracked && series.status === 'complete' && series.winnerId) {
    track(room, completeMatchCall(ids(room), series, nameOf(room)(series.winnerId)))
  }
}

/** Drops a player from the current series and tells the database. */
function leaveSeries(room: StoredRoom, playerId: PlayerId): RoomEvent[] {
  const series = room.series
  if (!series || !series.playerIds.includes(playerId) || series.status === 'complete') return []
  room.series = removeSeriesPlayer(series, playerId)
  if (room.seriesTracked) track(room, leavePlayerCall(ids(room), series, nameOf(room)(playerId)))
  return seriesChange(series, room.series)
}

/** Describes a series status change for clients, if any. */
function seriesChange(before: SeriesState, after: SeriesState): RoomEvent[] {
  if (before.status === after.status && before.bestOf === after.bestOf) return []
  const change = after.status === 'tiebreak' ? 'tiebreak'
    : after.status === 'extension-pending' ? 'target-reached'
      : after.status === 'complete' ? 'complete'
        : before.status === 'extension-pending' ? 'extended' : 'best-of'
  return [{ audience: 'all', type: 'series-update', change, ...(after.leaderIds[0] ? { playerId: after.leaderIds[0] } : {}) }]
}

/** Socket close code telling a client it is no longer in the room. */
export const CLOSE_REMOVED = 4001

/** New players may join in the lobby or between games, never mid-game. */
export function addPlayer(room: StoredRoom, player: StoredPlayer): CoreResult {
  if (room.phase === 'playing') return reject('GAME_IN_PROGRESS', 'New players can join once this game ends.')
  if (room.players.length >= MAX_PLAYERS) return reject('ROOM_FULL', `This room already has ${MAX_PLAYERS} players.`)
  room.players.push(player)
  room.names[player.id] = player.name
  // A new player is never ready, so any countdown stops.
  room.autoStartAt = null
  room.sequence += 1
  return { ok: true, events: [{ audience: 'all', type: 'player-joined', playerId: player.id, name: player.name }] }
}

type StateCommand = Exclude<ClientCommand, { type: 'sync' } | { type: 'heartbeat' }>

export function applyClientCommand(room: StoredRoom, actorId: PlayerId, command: StateCommand, ctx: CoreContext): CoreResult {
  const result = route(room, actorId, command, ctx)
  if (!result.ok) return result
  const automated = runAutomation(room, ctx)
  // Readying up keeps a running countdown; anything else that changes what would be dealt restarts it.
  room.autoStartAt = nextAutoStartAt(room, ctx.connected, ctx.now ?? Date.now(), command.type !== 'room.set-ready')
  room.sequence += 1
  return { ok: true, events: [...result.events, ...automated] }
}

function route(room: StoredRoom, actorId: PlayerId, command: StateCommand, ctx: CoreContext): CoreResult {
  const player = room.players.find((candidate) => candidate.id === actorId)
  if (!player) return reject('NOT_A_PLAYER', 'This connection is not a player in this room.')
  const isHost = room.hostPlayerId === actorId

  switch (command.type) {
    case 'room.set-ready': {
      if (room.phase === 'playing') return reject('INVALID_PHASE', 'Ready only applies between games.')
      player.ready = command.ready
      return { ok: true, events: [{ audience: 'all', type: 'player-ready', playerId: actorId, ready: command.ready }] }
    }

    case 'room.update-settings': {
      if (!isHost) return reject('NOT_HOST', 'Only the host can change room settings.')
      if (room.phase === 'playing') return reject('INVALID_PHASE', 'Settings can only change between games.')
      // Range checks only; whether the deck covers every hand is checked at start.
      const invalid = validateGameConfig(MIN_PLAYERS, command.settings)
      if (invalid) return reject('INVALID_SETTINGS', invalid)
      room.settings = { ...command.settings }
      return { ok: true, events: [{ audience: 'all', type: 'settings-changed', settings: room.settings }] }
    }

    case 'room.start-game':
      return startGame(room, isHost, ctx)

    case 'room.leave':
      return removeFromRoom(room, actorId, false, ctx)

    case 'room.remove-player': {
      if (!isHost) return reject('NOT_HOST', 'Only the host can remove players.')
      if (command.playerId === actorId) return reject('INVALID_TARGET', 'Use Leave room to leave.')
      return removeFromRoom(room, command.playerId, true, ctx)
    }

    case 'game.action': {
      if (room.phase !== 'playing' || !room.game) return reject('INVALID_PHASE', 'No game is in progress.')
      return applyEngine(room, { ...command.action, actorId } as GameCommand, ctx)
    }

    case 'series.set-best-of': {
      if (!isHost) return reject('NOT_HOST', 'Only the host can change the series length.')
      if (room.phase === 'playing') return reject('INVALID_PHASE', 'The series length can only change between games.')
      const invalid = validateBestOf(command.bestOf)
      if (invalid) return reject('INVALID_BEST_OF', invalid)
      room.bestOf = command.bestOf
      const series = room.series
      if (!series || series.status === 'complete') {
        return { ok: true, events: [{ audience: 'all', type: 'series-update', change: 'best-of' }] }
      }
      if (!canPlayGame(series)) return reject('INVALID_PHASE', 'Someone reached the target. Propose an extension or end the series.')
      room.series = changeBestOf(series, command.bestOf)
      if (room.seriesTracked && room.series.bestOf !== series.bestOf) {
        track(room, changeBestOfCall(ids(room), room.series, nameOf(room)(actorId)))
      }
      const events = seriesChange(series, room.series)
      return { ok: true, events: events.length ? events : [{ audience: 'all', type: 'series-update', change: 'best-of' }] }
    }

    case 'series.propose-extension':
    case 'series.end': {
      if (!isHost) return reject('NOT_HOST', 'Only the host can decide how the series continues.')
      const series = room.series
      if (!series) return reject('INVALID_PHASE', 'No series is in progress.')
      return withSeries(() => {
        if (command.type === 'series.end') {
          room.series = endSeries(series)
          trackCompletion(room, room.series)
          return [{ audience: 'all', type: 'series-update', change: 'complete', playerId: room.series.winnerId! }]
        }
        const proposed = proposeExtension(series, command.bestOf)
        room.series = proposed
        track(room, offerExtensionCall(ids(room), proposed))
        const events: RoomEvent[] = [{ audience: 'all', type: 'series-update', change: 'proposed' }]
        // Proposing is the host's yes. Otherwise the series sits waiting on a vote the host thinks they already gave.
        if (proposed.playerIds.includes(actorId)) {
          room.series = voteOnExtension(proposed, actorId, true)
          track(room, voteCall(ids(room), proposed, proposed.extension!.sequence, nameOf(room)(actorId), true))
          events.push(...seriesChange(proposed, room.series))
        }
        return events
      })
    }

    case 'series.vote': {
      const series = room.series
      if (!series) return reject('INVALID_PHASE', 'No series is in progress.')
      return withSeries(() => {
        const sequence = series.extension?.sequence ?? 0
        room.series = voteOnExtension(series, actorId, command.accept)
        track(room, voteCall(ids(room), series, sequence, nameOf(room)(actorId), command.accept))
        trackCompletion(room, room.series)
        const changed = seriesChange(series, room.series)
        return changed.length ? changed : [{ audience: 'all', type: 'series-update', change: 'vote', playerId: actorId }]
      })
    }

    case 'host.decide': {
      if (!isHost) return reject('NOT_HOST', 'Only the host can decide for a disconnected player.')
      if (room.phase !== 'playing' || !room.game) return reject('INVALID_PHASE', 'No game is in progress.')
      const target = room.players.find((candidate) => candidate.id === command.playerId)
      if (!target || !room.game.seatOrder.includes(target.id)) return reject('INVALID_TARGET', 'That player is not in this game.')
      if (ctx.connected.has(target.id)) return reject('PLAYER_CONNECTED', 'Host decisions only apply to disconnected players.')

      const decided: RoomEvent = { audience: 'all', type: 'host-decision', decision: command.decision, playerId: target.id }
      if (command.decision === 'skip-while-away') {
        target.skipWhileAway = true
        return { ok: true, events: [decided] }
      }
      const engineCommand: GameCommand = command.decision === 'forfeit-turn'
        ? { type: 'host-forfeit-turn', playerId: target.id }
        : command.decision === 'resolve-pending'
          ? { type: 'host-resolve-pending', playerId: target.id }
          : { type: 'host-remove-player', playerId: target.id }
      const result = applyEngine(room, engineCommand, ctx)
      if (!result.ok) return result
      // A removed player loses this game and leaves the current series.
      const seriesEvents = command.decision === 'remove' ? leaveSeries(room, target.id) : []
      return { ok: true, events: [decided, ...result.events, ...seriesEvents] }
    }
  }
}

function withSeries(apply: () => RoomEvent[]): CoreResult {
  try {
    return { ok: true, events: apply() }
  } catch (error) {
    if (error instanceof SeriesError) return reject(error.code, error.message)
    throw error
  }
}

/**
 * Removes a player between games. Mid-game removal goes through the host
 * decision flow instead, because it affects the cards in play.
 */
function removeFromRoom(room: StoredRoom, playerId: PlayerId, removedByHost: boolean, ctx: CoreContext): CoreResult {
  if (room.phase === 'playing') {
    return reject('INVALID_PHASE', removedByHost
      ? 'Players can be removed between games. Mid-game, wait for them to disconnect, then use the host options.'
      : 'You can leave once this game ends. Closing the tab keeps your seat until you return.')
  }
  const index = room.players.findIndex((candidate) => candidate.id === playerId)
  if (index < 0) return reject('INVALID_TARGET', 'That player is not in this room.')
  room.players.splice(index, 1)
  room.tickets = room.tickets.filter((ticket) => ticket.playerId !== playerId)
  room.previousWinnerIds = room.previousWinnerIds.filter((id) => id !== playerId)
  const events: RoomEvent[] = [{ audience: 'all', type: 'player-left', playerId, removedByHost }, ...leaveSeries(room, playerId)]

  if (room.hostPlayerId === playerId && room.players.length > 0) {
    // Prefer the next connected player clockwise from the old seat, else the next seat.
    const ordered = [...room.players.slice(index), ...room.players.slice(0, index)]
    const next = ordered.find((candidate) => ctx.connected.has(candidate.id)) ?? ordered[0]
    room.hostPlayerId = next.id
    events.push({ audience: 'all', type: 'host-changed', hostPlayerId: next.id })
  }
  return { ok: true, events }
}

/** Why a game cannot be dealt right now (ignoring who asks), or null if it can. */
function startProblem(room: StoredRoom, connected: ReadonlySet<PlayerId>): { code: string; message: string } | null {
  if (room.phase === 'playing') return { code: 'INVALID_PHASE', message: 'A game is already in progress.' }
  if (room.series?.status === 'extension-pending') {
    return { code: 'SERIES_DECISION_PENDING', message: seriesDecisionWait(room, room.series) }
  }
  if (room.players.length < MIN_PLAYERS) return { code: 'NOT_ENOUGH_PLAYERS', message: `At least ${MIN_PLAYERS} players are needed.` }
  const notReady = room.players.filter((player) => !player.ready || !connected.has(player.id))
  if (notReady.length > 0) {
    return { code: 'PLAYERS_NOT_READY', message: `Waiting for ${notReady.map((player) => player.name).join(', ')} to be connected and ready.` }
  }
  const invalid = validateGameConfig(room.players.length, room.settings)
  if (invalid) return { code: 'INVALID_SETTINGS', message: invalid }
  return null
}

/** Names who the series is waiting on, so a blocked deal says what to do next. */
function seriesDecisionWait(room: StoredRoom, series: SeriesState): string {
  const proposed = series.extension?.proposedBestOf
  if (!proposed) return `Someone reached the series target. Waiting for ${nameOf(room)(room.hostPlayerId)} to extend or end the series.`
  const voters = series.playerIds.filter((id) => !(id in series.extension!.votes)).map(nameOf(room))
  return `Waiting for ${voters.join(', ')} to vote on extending to best of ${proposed}.`
}

function startGame(room: StoredRoom, isHost: boolean, ctx: CoreContext): CoreResult {
  if (!isHost) return reject('NOT_HOST', 'Only the host can start the game.')
  const problem = startProblem(room, ctx.connected)
  if (problem) return reject(problem.code, problem.message)

  const playerIds = room.players.map((player) => player.id)
  const events: RoomEvent[] = startSeriesGame(room, playerIds)
  const choice = chooseStartingPlayer(playerIds, room.gameNumber === 0 ? null : room.previousWinnerIds, ctx.rng)
  const { state, events: gameEvents } = createGame(
    { gameId: `${room.roomCode}-${room.gameNumber + 1}`, playerIds, startingPlayerId: choice.playerId, config: room.settings },
    ctx.rng,
  )
  events.push(...gameEvents)
  room.game = state
  room.phase = 'playing'
  room.gameNumber += 1
  room.gameStartedAt = new Date().toISOString()
  room.firstPlayerDraw = choice.method === 'high-card' ? choice.highCard : null
  room.autoStartAt = null
  for (const player of room.players) {
    player.ready = false
    player.skipWhileAway = false
  }
  return { ok: true, events }
}

// ---------------------------------------------------------------------------
// Auto-deal: once everyone is connected and ready, the room deals by itself after a short countdown.

/** Whether the host's manual start would succeed right now. */
export function canAutoStart(room: StoredRoom, connected: ReadonlySet<PlayerId>): boolean {
  return startProblem(room, connected) === null
}

/**
 * The auto-deal time after a change: null if the room cannot start, the
 * running countdown if there is one and `restart` is false, else a fresh one.
 */
export function nextAutoStartAt(room: StoredRoom, connected: ReadonlySet<PlayerId>, now: number, restart: boolean): number | null {
  if (!canAutoStart(room, connected)) return null
  if (room.autoStartAt !== null && !restart) return room.autoStartAt
  return now + AUTO_START_DELAY_MS
}

/**
 * Deals the countdown's game if it is due, acting as the host so every start
 * check runs again. Returns null when nothing is due (no countdown, a
 * cancelled one, or an early or stale alarm), so a game is never dealt twice.
 */
export function runAutoStart(room: StoredRoom, ctx: CoreContext): CoreResult | null {
  const now = ctx.now ?? Date.now()
  if (room.autoStartAt === null || room.autoStartAt > now) return null
  room.autoStartAt = null
  return applyClientCommand(room, room.hostPlayerId, { type: 'room.start-game', commandId: 'auto-start' }, ctx)
}

/**
 * Makes sure a series is ready for the next game: starts a new one if needed,
 * brings in players who joined between games, and creates it in the database.
 */
function startSeriesGame(room: StoredRoom, playerIds: PlayerId[]): RoomEvent[] {
  const events: RoomEvent[] = []
  if (!room.series || room.series.status === 'complete') {
    room.series = createSeries((room.series?.number ?? 0) + 1, playerIds, room.bestOf)
    room.seriesTracked = false
    events.push({ audience: 'all', type: 'series-update', change: 'started' })
  }
  for (const id of playerIds) {
    if (room.series.playerIds.includes(id)) continue
    room.series = addSeriesPlayer(room.series, id)
    if (room.seriesTracked) track(room, addPlayerCall(ids(room), room.series, id, nameOf(room)(id)))
  }
  // Anyone in the series but not at the table left between games.
  for (const id of [...room.series.playerIds]) if (!playerIds.includes(id)) events.push(...leaveSeries(room, id))
  if (!room.seriesTracked) {
    track(room, startMatchCall(ids(room), room.series, nameOf(room)))
    room.seriesTracked = true
  }
  return events
}

function applyEngine(room: StoredRoom, command: GameCommand, ctx: CoreContext): CoreResult {
  const result = applyGameCommand(room.game!, command, ctx.rng)
  if (!result.ok) return reject(result.error.code, result.error.message)
  room.game = result.state
  return { ok: true, events: [...result.events, ...settleFinishedGame(room)] }
}

/** Once a game is scored: update the series and queue the database writes. */
function settleFinishedGame(room: StoredRoom): RoomEvent[] {
  const result = room.game?.result
  if (!result || room.phase !== 'playing') return []
  room.phase = 'round-ended'
  room.previousWinnerIds = [...result.score.winnerIds]
  const series = room.series
  if (!series || !canPlayGame(series)) return []
  room.series = recordSeriesGame(series, result.score.winnerIds)
  track(room, recordGameCall({
    ids: ids(room),
    series: room.series,
    gameNumber: room.gameNumber,
    startedAt: room.gameStartedAt ?? new Date().toISOString(),
    result,
    nameOf: nameOf(room),
  }))
  return seriesChange(series, room.series)
}

/**
 * Handles a socket opening or closing: passes the host role on if the host is
 * gone, clears skip-while-away for a returning player, and runs automation.
 */
export function applyConnectionChange(room: StoredRoom, playerId: PlayerId, connected: boolean, ctx: CoreContext): RoomEvent[] {
  const events: RoomEvent[] = [{ audience: 'all', type: 'player-connection', playerId, connected }]
  const player = room.players.find((candidate) => candidate.id === playerId)
  if (player && connected) player.skipWhileAway = false

  if (!ctx.connected.has(room.hostPlayerId)) {
    const nextHost = nextConnectedClockwise(room, room.hostPlayerId, ctx.connected)
    if (nextHost) {
      room.hostPlayerId = nextHost
      events.push({ audience: 'all', type: 'host-changed', hostPlayerId: nextHost })
    }
  }
  events.push(...runAutomation(room, ctx))
  room.autoStartAt = nextAutoStartAt(room, ctx.connected, ctx.now ?? Date.now(), false)
  room.sequence += 1
  return events
}

function nextConnectedClockwise(room: StoredRoom, fromId: PlayerId, connected: ReadonlySet<PlayerId>): PlayerId | null {
  const ids = room.players.map((player) => player.id)
  const start = ids.indexOf(fromId)
  for (let offset = 1; offset <= ids.length; offset += 1) {
    const candidate = ids[(start + offset) % ids.length]
    if (connected.has(candidate)) return candidate
  }
  return null
}

/**
 * Applies the rules for disconnected players that need no host input:
 * - In the Done window, disconnected players count as done (settling any owed card first).
 * - Players the host set to skip-while-away have pending cards resolved and turns forfeited.
 */
export function runAutomation(room: StoredRoom, ctx: CoreContext): RoomEvent[] {
  const events: RoomEvent[] = []
  for (let guard = 0; guard < 50; guard += 1) {
    const game = room.game
    if (room.phase !== 'playing' || !game) break
    const step = nextAutomaticCommand(room, ctx)
    if (!step) break
    const result = applyGameCommand(game, step, ctx.rng)
    if (!result.ok) break
    room.game = result.state
    events.push(...result.events, ...settleFinishedGame(room))
  }
  return events
}

function nextAutomaticCommand(room: StoredRoom, ctx: CoreContext): GameCommand | null {
  const game = room.game!
  const away = (id: PlayerId) => !ctx.connected.has(id)
  const skipping = (id: PlayerId) => away(id) && room.players.some((player) => player.id === id && player.skipWhileAway)
  const hasPending = (id: PlayerId) => game.players[id].pendingCards.length > 0 || game.pendingGives.some((give) => give.giverId === id)
  const phase = gamePhase(game)

  if (phase === 'done-window') {
    for (const id of game.seatOrder) {
      if (!away(id) || isProtected(game, id) || game.players[id].done) continue
      if (game.pendingGives.some((give) => give.giverId === id)) return { type: 'host-resolve-pending', playerId: id }
      return { type: 'mark-done', actorId: id }
    }
    return null
  }

  for (const id of game.seatOrder) {
    if (skipping(id) && hasPending(id)) return { type: 'host-resolve-pending', playerId: id }
  }
  const current = game.round.currentPlayerId
  if (current && skipping(current)) return { type: 'host-forfeit-turn', playerId: current }
  return null
}

export function snapshotFor(room: StoredRoom, viewerId: PlayerId | null, connected: ReadonlySet<PlayerId>): RoomSnapshot {
  return {
    roomCode: room.roomCode,
    phase: room.phase,
    hostPlayerId: room.hostPlayerId,
    players: room.players.map(({ id, name, ready, joinedAt, skipWhileAway }) => ({
      id,
      name,
      ready,
      joinedAt,
      skipWhileAway,
      connected: connected.has(id),
    })),
    settings: { ...room.settings },
    sequence: room.sequence,
    gameNumber: room.gameNumber,
    game: room.game ? viewFor(room.game, viewerId) : null,
    firstPlayerDraw: room.firstPlayerDraw,
    previousWinnerIds: [...room.previousWinnerIds],
    bestOf: room.bestOf,
    series: room.series ? seriesView(room.series) : null,
    names: { ...room.names },
    tracking: { enabled: room.trackingEnabled, pendingWrites: room.outbox.length },
    autoStartAt: room.autoStartAt,
  }
}

function seriesView(series: SeriesState): SeriesView {
  return {
    number: series.number,
    bestOf: series.bestOf,
    targetWins: series.targetWins,
    status: series.status,
    gamesPlayed: series.gamesPlayed,
    standings: series.playerIds.map((playerId) => ({ playerId, wins: series.wins[playerId] ?? 0 })),
    leaderIds: [...series.leaderIds],
    extension: series.extension ? { proposedBestOf: series.extension.proposedBestOf, votes: { ...series.extension.votes } } : null,
    winnerId: series.winnerId,
  }
}
