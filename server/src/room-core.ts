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
import type { ClientCommand, RoomEvent, RoomSnapshot } from '../../shared/protocol'
import type { StoredPlayer, StoredRoom } from './types'

export const DEFAULT_SETTINGS: GameConfig = { handSize: 4, deckCount: 1 }

export interface CoreContext {
  connected: ReadonlySet<PlayerId>
  rng: Rng
}

export type CoreResult = { ok: true; events: RoomEvent[] } | { ok: false; code: string; message: string }

const reject = (code: string, message: string): CoreResult => ({ ok: false, code, message })

export function createRoom(roomCode: string, host: StoredPlayer): StoredRoom {
  return {
    schemaVersion: 2,
    roomCode,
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
  }
}

/** Socket close code telling a client it is no longer in the room. */
export const CLOSE_REMOVED = 4001

/** New players may join in the lobby or between games, never mid-game. */
export function addPlayer(room: StoredRoom, player: StoredPlayer): CoreResult {
  if (room.phase === 'playing') return reject('GAME_IN_PROGRESS', 'New players can join once this game ends.')
  if (room.players.length >= MAX_PLAYERS) return reject('ROOM_FULL', `This room already has ${MAX_PLAYERS} players.`)
  room.players.push(player)
  room.sequence += 1
  return { ok: true, events: [{ audience: 'all', type: 'player-joined', playerId: player.id, name: player.name }] }
}

type StateCommand = Exclude<ClientCommand, { type: 'sync' } | { type: 'heartbeat' }>

export function applyClientCommand(room: StoredRoom, actorId: PlayerId, command: StateCommand, ctx: CoreContext): CoreResult {
  const result = route(room, actorId, command, ctx)
  if (!result.ok) return result
  const automated = runAutomation(room, ctx)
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
      return result.ok ? { ok: true, events: [decided, ...result.events] } : result
    }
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
  const events: RoomEvent[] = [{ audience: 'all', type: 'player-left', playerId, removedByHost }]

  if (room.hostPlayerId === playerId && room.players.length > 0) {
    // Prefer the next connected player clockwise from the old seat, else the next seat.
    const ordered = [...room.players.slice(index), ...room.players.slice(0, index)]
    const next = ordered.find((candidate) => ctx.connected.has(candidate.id)) ?? ordered[0]
    room.hostPlayerId = next.id
    events.push({ audience: 'all', type: 'host-changed', hostPlayerId: next.id })
  }
  return { ok: true, events }
}

function startGame(room: StoredRoom, isHost: boolean, ctx: CoreContext): CoreResult {
  if (!isHost) return reject('NOT_HOST', 'Only the host can start the game.')
  if (room.phase === 'playing') return reject('INVALID_PHASE', 'A game is already in progress.')
  if (room.players.length < MIN_PLAYERS) return reject('NOT_ENOUGH_PLAYERS', `At least ${MIN_PLAYERS} players are needed.`)
  const notReady = room.players.filter((player) => !player.ready || !ctx.connected.has(player.id))
  if (notReady.length > 0) {
    return reject('PLAYERS_NOT_READY', `Waiting for ${notReady.map((player) => player.name).join(', ')} to be connected and ready.`)
  }
  const invalid = validateGameConfig(room.players.length, room.settings)
  if (invalid) return reject('INVALID_SETTINGS', invalid)

  const playerIds = room.players.map((player) => player.id)
  const choice = chooseStartingPlayer(playerIds, room.gameNumber === 0 ? null : room.previousWinnerIds, ctx.rng)
  const { state, events } = createGame(
    { gameId: `${room.roomCode}-${room.gameNumber + 1}`, playerIds, startingPlayerId: choice.playerId, config: room.settings },
    ctx.rng,
  )
  room.game = state
  room.phase = 'playing'
  room.gameNumber += 1
  room.firstPlayerDraw = choice.method === 'high-card' ? choice.highCard : null
  for (const player of room.players) {
    player.ready = false
    player.skipWhileAway = false
  }
  return { ok: true, events }
}

function applyEngine(room: StoredRoom, command: GameCommand, ctx: CoreContext): CoreResult {
  const result = applyGameCommand(room.game!, command, ctx.rng)
  if (!result.ok) return reject(result.error.code, result.error.message)
  room.game = result.state
  settleFinishedGame(room)
  return { ok: true, events: result.events }
}

function settleFinishedGame(room: StoredRoom): void {
  if (room.game?.result && room.phase === 'playing') {
    room.phase = 'round-ended'
    room.previousWinnerIds = [...room.game.result.score.winnerIds]
  }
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
    events.push(...result.events)
    settleFinishedGame(room)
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
  }
}
