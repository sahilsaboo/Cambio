import { applyGameAction, applyMatchClaim, resolvePrivateReveal } from './game-engine-adapter'
import { parseClientCommand, type PublicRoomSnapshot, type RoomEvent, type ServerMessage } from './protocol'
import type { Env, JoinResponse, SocketAttachment, StoredPlayer, StoredRoom } from './types'
import { errorResponse, json, normalizePlayerName, playerNameKey, randomToken } from './utils'

const ROOM_KEY = 'room-state'
const MAX_EVENT_LOG = 512
const MAX_COMMAND_RECEIPTS = 512
const SOCKET_TICKET_TTL_MS = 60_000

export class CambioRoom implements DurableObject {
  private room: StoredRoom | null = null
  private commandQueue: Promise<void> = Promise.resolve()

  constructor(private readonly state: DurableObjectState, private readonly env: Env) {
    void this.env
    this.state.blockConcurrencyWhile(async () => {
      this.room = (await this.state.storage.get<StoredRoom>(ROOM_KEY)) ?? null
    })
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'POST' && url.pathname === '/create') return this.create(request)
    if (request.method === 'POST' && url.pathname === '/join') return this.join(request)
    if (request.method === 'GET' && url.pathname === '/socket') return this.connectWebSocket(request)
    if (request.method === 'GET' && url.pathname === '/snapshot') {
      return this.room ? json(this.publicSnapshot()) : errorResponse(404, 'ROOM_NOT_FOUND', 'Room does not exist.')
    }
    return errorResponse(404, 'NOT_FOUND', 'Route not found.')
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const input = typeof message === 'string' ? message : new TextDecoder().decode(message)
    this.commandQueue = this.commandQueue
      .then(() => this.processSocketMessage(socket, input))
      .catch((error: unknown) => {
        console.error('WebSocket command failed', error)
        this.send(socket, {
          type: 'command.error',
          code: 'INTERNAL_ERROR',
          message: 'The room could not process that command.',
          latestSequence: this.room?.sequence ?? 0,
        })
      })
    await this.commandQueue
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    socket.close(code, reason)
    await this.broadcastSnapshot()
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    socket.close(1011, 'WebSocket error')
    await this.broadcastSnapshot()
  }

  private async create(request: Request): Promise<Response> {
    if (this.room) return errorResponse(409, 'ROOM_EXISTS', 'This room code is already in use.')
    const body = await readJson(request)
    const roomCode = typeof body.roomCode === 'string' ? body.roomCode : null
    const playerName = typeof body.playerName === 'string' ? normalizePlayerName(body.playerName) : null
    if (!roomCode || !playerName) return errorResponse(400, 'INVALID_CREATE', 'A valid room code and player name are required.')

    const host = this.newPlayer(playerName)
    this.room = {
      roomCode,
      phase: 'lobby',
      hostPlayerId: host.id,
      players: [host],
      sequence: 0,
      events: [],
      processedCommandIds: [],
      tickets: [],
      matchingWindow: null,
      game: null,
    }
    const result = this.issueSession(host)
    await this.persist()
    return json(result, { status: 201 })
  }

  private async join(request: Request): Promise<Response> {
    if (!this.room) return errorResponse(404, 'ROOM_NOT_FOUND', 'Room does not exist.')
    const body = await readJson(request)
    const playerName = typeof body.playerName === 'string' ? normalizePlayerName(body.playerName) : null
    const resumeToken = typeof body.resumeToken === 'string' ? body.resumeToken : null
    if (!playerName) return errorResponse(400, 'INVALID_NAME', 'Choose a name between 1 and 32 characters.')

    const normalizedName = playerNameKey(playerName)
    let player = this.room.players.find((candidate) => candidate.normalizedName === normalizedName)
    if (player && resumeToken && resumeToken !== player.resumeToken) {
      return errorResponse(409, 'NAME_IN_USE', 'That name is already associated with another local identity.')
    }
    if (!player) {
      if (this.room.phase !== 'lobby') return errorResponse(409, 'GAME_IN_PROGRESS', 'New players cannot join this game in progress.')
      player = this.newPlayer(playerName)
      this.room.players.push(player)
      await this.appendEvent('player.joined', { playerId: player.id, name: player.name }, player.id, false)
    }

    const result = this.issueSession(player)
    await this.persist()
    await this.broadcastSnapshot()
    return json(result)
  }

  private async connectWebSocket(request: Request): Promise<Response> {
    if (!this.room) return errorResponse(404, 'ROOM_NOT_FOUND', 'Room does not exist.')
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return errorResponse(426, 'UPGRADE_REQUIRED', 'Use a WebSocket upgrade request.')
    }

    const url = new URL(request.url)
    const ticketToken = url.searchParams.get('ticket')
    const clientId = url.searchParams.get('clientId')?.slice(0, 64) || crypto.randomUUID()
    const now = Date.now()
    this.room.tickets = this.room.tickets.filter((ticket) => ticket.expiresAt > now)
    const ticketIndex = this.room.tickets.findIndex((ticket) => ticket.token === ticketToken)
    if (ticketIndex < 0) return errorResponse(401, 'INVALID_TICKET', 'Socket ticket is invalid or expired.')
    const [ticket] = this.room.tickets.splice(ticketIndex, 1)
    const player = this.room.players.find((candidate) => candidate.id === ticket.playerId)
    if (!player) return errorResponse(401, 'INVALID_TICKET', 'Socket ticket player no longer exists.')

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.state.acceptWebSocket(server)
    server.serializeAttachment({ playerId: player.id, clientId } satisfies SocketAttachment)
    await this.persist()
    this.send(server, { type: 'session.ready', playerId: player.id, clientId, snapshot: this.publicSnapshot() })
    await this.broadcastSnapshot(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  private async processSocketMessage(socket: WebSocket, input: string): Promise<void> {
    if (!this.room) return
    const attachment = socket.deserializeAttachment() as SocketAttachment | null
    if (!attachment || !this.room.players.some((player) => player.id === attachment.playerId)) {
      this.sendError(socket, undefined, 'NOT_A_PLAYER', 'This connection is not associated with a room player.')
      return
    }

    const command = parseClientCommand(input)
    if (!command) {
      this.sendError(socket, undefined, 'BAD_MESSAGE', 'Message is not a supported Cambio command.')
      return
    }

    const receiptKey = `${attachment.playerId}:${command.commandId}`
    if (this.room.processedCommandIds.includes(receiptKey)) {
      this.send(socket, { type: 'command.ack', commandId: command.commandId, latestSequence: this.room.sequence })
      return
    }

    if (command.type === 'sync') {
      this.sync(socket, command.afterSequence)
      this.rememberCommand(receiptKey)
      await this.persist()
      return
    }
    if (command.type === 'heartbeat') {
      this.send(socket, { type: 'heartbeat', at: new Date().toISOString() })
      this.rememberCommand(receiptKey)
      await this.persist()
      return
    }

    if ('expectedSequence' in command && command.expectedSequence !== this.room.sequence) {
      this.sendError(socket, command.commandId, 'STALE_STATE', `Expected sequence ${this.room.sequence}; resync before retrying.`)
      return
    }

    if (command.type === 'room.set-ready') {
      const player = this.room.players.find((candidate) => candidate.id === attachment.playerId)
      if (!player || this.room.phase !== 'lobby') {
        this.sendError(socket, command.commandId, 'INVALID_ACTION', 'Ready state can only change in the lobby.')
        return
      }
      player.ready = command.ready
      await this.appendEvent('player.ready-changed', { playerId: player.id, ready: player.ready }, player.id)
      this.rememberCommand(receiptKey)
      await this.persist()
      this.send(socket, { type: 'command.ack', commandId: command.commandId, latestSequence: this.room.sequence })
      return
    }

    if (command.type === 'game.action') {
      const result = applyGameAction(this.room, attachment.playerId, command.action)
      if (!result.ok) {
        this.sendError(socket, command.commandId, result.code, result.message)
        return
      }
      this.room.game = result.value.nextGame
      await this.appendEvent(result.value.eventType, result.value.eventPayload, attachment.playerId)
    } else if (command.type === 'match.claim') {
      if (!this.room.matchingWindow || this.room.matchingWindow.sequence !== command.matchingWindowSequence) {
        this.sendError(socket, command.commandId, 'MATCH_WINDOW_CLOSED', 'That matching window is no longer open.')
        return
      }
      const targetKey = `${command.targetPlayerId}:${command.targetSlotId}`
      if (this.room.matchingWindow.claimedTargets.includes(targetKey)) {
        this.sendError(socket, command.commandId, 'MATCH_ALREADY_CLAIMED', 'Another matching attempt reached this card first.')
        return
      }
      const result = applyMatchClaim(this.room, attachment.playerId, command)
      if (!result.ok) {
        this.sendError(socket, command.commandId, result.code, result.message)
        return
      }
      // This mutation and reducer transition run inside commandQueue, making
      // the first valid claim the only accepted claim for this target.
      this.room.matchingWindow.claimedTargets.push(targetKey)
      this.room.game = result.value.nextGame
      await this.appendEvent(result.value.eventType, result.value.eventPayload, attachment.playerId)
    } else if (command.type === 'private.reveal.request') {
      const result = resolvePrivateReveal(this.room, attachment.playerId, command)
      if (!result.ok) {
        this.sendError(socket, command.commandId, result.code, result.message)
        return
      }
      // Never persisted or broadcast: card identities go only to the actor.
      this.send(socket, { type: 'private.reveal', commandId: command.commandId, cards: result.value })
    }

    this.rememberCommand(receiptKey)
    await this.persist()
    this.send(socket, { type: 'command.ack', commandId: command.commandId, latestSequence: this.room.sequence })
  }

  private newPlayer(name: string): StoredPlayer {
    return {
      id: crypto.randomUUID(),
      name,
      normalizedName: playerNameKey(name),
      ready: false,
      joinedAt: new Date().toISOString(),
      resumeToken: randomToken(),
    }
  }

  private issueSession(player: StoredPlayer): JoinResponse {
    if (!this.room) throw new Error('Room not initialized')
    const ticket = { token: randomToken(), playerId: player.id, expiresAt: Date.now() + SOCKET_TICKET_TTL_MS }
    this.room.tickets.push(ticket)
    return {
      roomCode: this.room.roomCode,
      playerId: player.id,
      playerName: player.name,
      resumeToken: player.resumeToken,
      socketTicket: ticket.token,
      socketTicketExpiresAt: new Date(ticket.expiresAt).toISOString(),
    }
  }

  private publicSnapshot(): PublicRoomSnapshot {
    if (!this.room) throw new Error('Room not initialized')
    const connected = new Set(
      this.state.getWebSockets()
        .map((socket) => socket.deserializeAttachment() as SocketAttachment | null)
        .filter((attachment): attachment is SocketAttachment => Boolean(attachment))
        .map((attachment) => attachment.playerId),
    )
    return {
      roomCode: this.room.roomCode,
      phase: this.room.phase,
      hostPlayerId: this.room.hostPlayerId,
      players: this.room.players.map(({ id, name, ready, joinedAt }) => ({ id, name, ready, joinedAt, connected: connected.has(id) })),
      latestSequence: this.room.sequence,
      matchingWindow: this.room.matchingWindow,
      game: this.room.game,
    }
  }

  private sync(socket: WebSocket, afterSequence: number): void {
    if (!this.room) return
    const earliest = this.room.events[0]?.sequence ?? this.room.sequence
    if (!Number.isInteger(afterSequence) || afterSequence < earliest - 1 || afterSequence > this.room.sequence) {
      this.send(socket, { type: 'room.snapshot', snapshot: this.publicSnapshot() })
      return
    }
    this.send(socket, {
      type: 'room.events',
      events: this.room.events.filter((event) => event.sequence > afterSequence),
      latestSequence: this.room.sequence,
    })
  }

  private async appendEvent(type: string, payload: unknown, actorPlayerId?: string, broadcast = true): Promise<RoomEvent> {
    if (!this.room) throw new Error('Room not initialized')
    const event: RoomEvent = {
      sequence: ++this.room.sequence,
      type,
      payload,
      at: new Date().toISOString(),
      ...(actorPlayerId ? { actorPlayerId } : {}),
    }
    this.room.events.push(event)
    this.room.events = this.room.events.slice(-MAX_EVENT_LOG)
    if (broadcast) this.broadcast({ type: 'room.event', event })
    return event
  }

  private rememberCommand(receiptKey: string): void {
    if (!this.room) return
    this.room.processedCommandIds.push(receiptKey)
    this.room.processedCommandIds = this.room.processedCommandIds.slice(-MAX_COMMAND_RECEIPTS)
  }

  private async persist(): Promise<void> {
    if (!this.room) return
    this.room.tickets = this.room.tickets.filter((ticket) => ticket.expiresAt > Date.now())
    await this.state.storage.put(ROOM_KEY, this.room)
  }

  private sendError(socket: WebSocket, commandId: string | undefined, code: Extract<ServerMessage, { type: 'command.error' }>['code'], message: string): void {
    this.send(socket, { type: 'command.error', ...(commandId ? { commandId } : {}), code, message, latestSequence: this.room?.sequence ?? 0 })
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    try {
      socket.send(JSON.stringify(message))
    } catch (error) {
      console.warn('Could not send WebSocket message', error)
    }
  }

  private broadcast(message: ServerMessage, except?: WebSocket): void {
    for (const socket of this.state.getWebSockets()) {
      if (socket !== except) this.send(socket, message)
    }
  }

  private async broadcastSnapshot(except?: WebSocket): Promise<void> {
    if (!this.room) return
    this.broadcast({ type: 'room.snapshot', snapshot: this.publicSnapshot() }, except)
  }
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await request.json()
    return value && typeof value === 'object' ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}
