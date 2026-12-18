import { createCryptoRng } from '../../shared/engine/cards'
import type { PlayerId } from '../../shared/engine/types'
import { eventsFor } from '../../shared/engine/view'
import { extractCommandId, parseClientCommand, type RoomEvent, type ServerMessage } from '../../shared/protocol'
import { addPlayer, applyClientCommand, applyConnectionChange, CLOSE_REMOVED, createRoom, runAutoStart, snapshotFor, type CoreContext } from './room-core'
import { deliver, MAX_TRACKING_ATTEMPTS, retryDelayMs, type SupabaseConfig } from './tracking'
import type { Env, JoinResponse, SocketAttachment, StoredPlayer, StoredRoom } from './types'
import { errorResponse, json, normalizePlayerName, playerNameKey, randomToken } from './utils'

const ROOM_KEY = 'room-state'
const MAX_COMMAND_RECEIPTS = 512
const SOCKET_TICKET_TTL_MS = 60_000
/** A room nobody has touched in this long, with nobody connected, may be replaced by a new room with the same code. */
const ROOM_IDLE_EXPIRY_MS = 12 * 60 * 60 * 1000

/**
 * One Durable Object per room code. Every message and connection change runs
 * through a single promise queue, so commands (including simultaneous match
 * attempts) are applied one at a time in arrival order.
 */
export class CambioRoom implements DurableObject {
  private room: StoredRoom | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly state: DurableObjectState, private readonly env: Env) {
    void this.env
    this.state.blockConcurrencyWhile(async () => {
      const stored = await this.state.storage.get<StoredRoom>(ROOM_KEY)
      // Rooms saved by earlier versions are discarded. Fields added within version 3 get defaults.
      this.room = stored?.schemaVersion === 3 ? { ...stored, autoStartAt: stored.autoStartAt ?? null } : null
    })
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'POST' && url.pathname === '/create') return this.enqueue(() => this.create(request))
    if (request.method === 'POST' && url.pathname === '/join') return this.enqueue(() => this.join(request))
    if (request.method === 'GET' && url.pathname === '/socket') return this.enqueue(() => this.connectWebSocket(request))
    if (request.method === 'GET' && url.pathname === '/snapshot') {
      return this.room ? json(snapshotFor(this.room, null, this.connectedPlayers())) : errorResponse(404, 'ROOM_NOT_FOUND', 'Room does not exist.')
    }
    return errorResponse(404, 'NOT_FOUND', 'Route not found.')
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const input = typeof message === 'string' ? message : new TextDecoder().decode(message)
    await this.enqueue(async () => {
      try {
        await this.processSocketMessage(socket, input)
      } catch (error) {
        console.error('WebSocket command failed', error)
        this.sendError(socket, undefined, 'INTERNAL_ERROR', 'The room could not process that command.')
      }
    })
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    try {
      socket.close(code, reason)
    } catch {
      // Already closed.
    }
    await this.enqueue(() => this.handleDisconnect(socket))
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    try {
      socket.close(1011, 'WebSocket error')
    } catch {
      // Already closed.
    }
    await this.enqueue(() => this.handleDisconnect(socket))
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  // -------------------------------------------------------------------------
  // HTTP lifecycle

  private async create(request: Request): Promise<Response> {
    if (this.room && !this.isExpired()) return errorResponse(409, 'ROOM_EXISTS', 'This room code is already in use.')
    const body = await readJson(request)
    const roomCode = typeof body.roomCode === 'string' ? body.roomCode : null
    const playerName = typeof body.playerName === 'string' ? normalizePlayerName(body.playerName) : null
    if (!roomCode || !playerName) return errorResponse(400, 'INVALID_CREATE', 'A valid room code and player name are required.')

    const host = newPlayer(playerName)
    this.room = createRoom(roomCode, host, {
      instanceId: crypto.randomUUID().slice(0, 8),
      trackingEnabled: this.supabase() !== null,
    })
    const result = this.issueSession(host)
    await this.persist()
    return json(result, { status: 201 })
  }

  private async join(request: Request): Promise<Response> {
    if (!this.room || this.room.players.length === 0) return errorResponse(404, 'ROOM_NOT_FOUND', 'No room with that code. Check the code and try again.')
    const body = await readJson(request)
    const playerName = typeof body.playerName === 'string' ? normalizePlayerName(body.playerName) : null
    const resumeToken = typeof body.resumeToken === 'string' ? body.resumeToken : null
    if (!playerName) return errorResponse(400, 'INVALID_NAME', 'Choose a name between 1 and 32 characters.')

    let player = this.room.players.find((candidate) => candidate.normalizedName === playerNameKey(playerName))
    // Without the matching token, a taken name can only be reclaimed (e.g. from a new device) while its owner is offline.
    const tokenMatches = Boolean(player && resumeToken === player.resumeToken)
    if (player && !tokenMatches && (resumeToken || this.connectedPlayers().has(player.id))) {
      return errorResponse(409, 'NAME_IN_USE', 'Someone in this room is already using that name. Pick another.')
    }
    if (!player) {
      player = newPlayer(playerName)
      const added = addPlayer(this.room, player)
      if (!added.ok) return errorResponse(409, added.code, added.message)
      this.broadcastUpdate(added.events)
    }

    const result = this.issueSession(player)
    await this.persist()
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

    const wasConnected = this.connectedPlayers().has(player.id)
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.state.acceptWebSocket(server)
    server.serializeAttachment({ playerId: player.id, clientId } satisfies SocketAttachment)

    const connected = this.connectedPlayers()
    this.send(server, { type: 'session.ready', playerId: player.id, clientId, snapshot: snapshotFor(this.room, player.id, connected) })
    if (!wasConnected) {
      const events = applyConnectionChange(this.room, player.id, true, this.context(connected))
      this.broadcastUpdate(events)
    }
    await this.persist()
    return new Response(null, { status: 101, webSocket: client })
  }

  private async handleDisconnect(socket: WebSocket): Promise<void> {
    if (!this.room) return
    const attachment = socket.deserializeAttachment() as SocketAttachment | null
    if (!attachment) return
    const connected = this.connectedPlayers(socket)
    // Another tab for the same player may still be open.
    if (connected.has(attachment.playerId)) return
    const events = applyConnectionChange(this.room, attachment.playerId, false, this.context(connected))
    await this.persist()
    this.broadcastUpdate(events, socket)
  }

  // -------------------------------------------------------------------------
  // Commands

  private async processSocketMessage(socket: WebSocket, input: string): Promise<void> {
    if (!this.room) return
    const attachment = socket.deserializeAttachment() as SocketAttachment | null
    if (!attachment || !this.room.players.some((player) => player.id === attachment.playerId)) {
      this.sendError(socket, undefined, 'NOT_A_PLAYER', 'This connection is not associated with a room player.')
      return
    }

    const command = parseClientCommand(input)
    if (!command) {
      this.sendError(socket, extractCommandId(input), 'BAD_MESSAGE', 'Message is not a supported Cambio command.')
      return
    }

    // Retries of an already-applied command are acknowledged, not re-applied.
    const receiptKey = `${attachment.playerId}:${command.commandId}`
    if (this.room.processedCommandIds.includes(receiptKey)) {
      this.send(socket, { type: 'command.ack', commandId: command.commandId, sequence: this.room.sequence })
      return
    }

    if (command.type === 'sync') {
      this.send(socket, { type: 'room.snapshot', snapshot: snapshotFor(this.room, attachment.playerId, this.connectedPlayers()) })
      return
    }
    if (command.type === 'heartbeat') {
      this.send(socket, { type: 'heartbeat', at: new Date().toISOString() })
      return
    }

    const result = applyClientCommand(this.room, attachment.playerId, command, this.context(this.connectedPlayers()))
    if (!result.ok) {
      this.sendError(socket, command.commandId, result.code, result.message)
      return
    }
    this.rememberCommand(receiptKey)
    await this.persist()
    this.send(socket, { type: 'command.ack', commandId: command.commandId, sequence: this.room.sequence })

    const departed = command.type === 'room.leave' ? attachment.playerId : command.type === 'room.remove-player' ? command.playerId : null
    if (departed) this.closePlayerSockets(departed, command.type === 'room.leave' ? 'Left the room' : 'Removed by the host')
    this.broadcastUpdate(result.events)
  }

  /** Disconnects every socket for a player who is no longer in the room. */
  private closePlayerSockets(playerId: PlayerId, reason: string): void {
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null
      if (attachment?.playerId !== playerId) continue
      socket.serializeAttachment(null)
      try {
        socket.close(CLOSE_REMOVED, reason)
      } catch {
        // Already closed.
      }
    }
  }

  // -------------------------------------------------------------------------
  // Result tracking: deliver queued database writes in order, outside the command queue.

  private supabase(): SupabaseConfig | null {
    const url = this.env.SUPABASE_URL
    const serviceKey = this.env.SUPABASE_SERVICE_ROLE_KEY
    return url && serviceKey ? { url, serviceKey } : null
  }

  // -------------------------------------------------------------------------
  // Alarm: a Durable Object has one, shared by auto-deal and outbox delivery.
  // It is set to the earlier of the two due times; on wake it does whichever is due.

  /** When the next outbox call should go out, or null if there is nothing to send. */
  private nextDeliveryAt(): number | null {
    const next = this.room?.outbox[0]
    return next && this.supabase() ? Math.max(Date.now(), next.notBefore) : null
  }

  /**
   * Points the alarm at the earliest due job. A stale alarm left behind (say,
   * for a cancelled countdown) is harmless: it wakes, finds nothing due, and re-arms.
   * Inside alarm() the alarm is always rewritten, since the one running is about to be cleared.
   */
  private async scheduleAlarm(force = false): Promise<void> {
    const due = [this.room?.autoStartAt ?? null, this.nextDeliveryAt()].filter((time): time is number => time !== null)
    if (due.length === 0) return
    const next = Math.min(...due)
    if (force || (await this.state.storage.getAlarm()) !== next) await this.state.storage.setAlarm(next)
  }

  async alarm(): Promise<void> {
    await this.enqueue(() => this.autoStart())
    await this.deliverOutbox()
    await this.enqueue(() => this.scheduleAlarm(true))
  }

  /** Deals the next game if the countdown is due. runAutoStart re-checks everything, so early or stale alarms do nothing. */
  private async autoStart(): Promise<void> {
    if (!this.room) return
    const result = runAutoStart(this.room, this.context(this.connectedPlayers()))
    if (!result) return
    await this.persist()
    if (result.ok) this.broadcastUpdate(result.events)
    else {
      console.warn(`Auto-deal skipped: ${result.code} ${result.message}`)
      this.broadcastUpdate([])
    }
  }

  private async deliverOutbox(): Promise<void> {
    const config = this.supabase()
    if (!config || !this.room) return
    let delivered = false
    for (let step = 0; step < 50; step += 1) {
      const call = this.room?.outbox[0]
      if (!call || call.notBefore > Date.now()) break
      // The network call happens outside the queue so games never wait on the database.
      const result = await deliver(config, call)
      let retrying = false
      await this.enqueue(async () => {
        const room = this.room
        if (!room) return
        const index = room.outbox.findIndex((entry) => entry.id === call.id)
        if (index < 0) return
        const entry = room.outbox[index]
        if (result.ok) {
          room.outbox.splice(index, 1)
          delivered = true
        } else {
          entry.attempts += 1
          if (!result.retryable || entry.attempts >= MAX_TRACKING_ATTEMPTS) {
            console.error(`Dropping tracking call ${entry.fn} after ${entry.attempts} attempt(s): ${result.message}`)
            room.outbox.splice(index, 1)
          } else {
            console.warn(`Tracking call ${entry.fn} failed (attempt ${entry.attempts}), retrying: ${result.message}`)
            entry.notBefore = Date.now() + retryDelayMs(entry.attempts)
            retrying = true
          }
        }
        await this.state.storage.put(ROOM_KEY, room)
      })
      if (retrying) break
    }
    if (delivered) this.broadcastUpdate([])
  }

  private isExpired(): boolean {
    if (!this.room) return true
    if (this.room.players.length === 0) return true
    return Date.now() - this.room.lastActivityAt > ROOM_IDLE_EXPIRY_MS && this.connectedPlayers().size === 0
  }

  // -------------------------------------------------------------------------
  // Helpers

  private context(connected: ReadonlySet<PlayerId>): CoreContext {
    return { connected, rng: createCryptoRng() }
  }

  private connectedPlayers(except?: WebSocket): Set<PlayerId> {
    const ids = new Set<PlayerId>()
    for (const socket of this.state.getWebSockets()) {
      if (socket === except || socket.readyState !== WebSocket.OPEN) continue
      const attachment = socket.deserializeAttachment() as SocketAttachment | null
      if (attachment) ids.add(attachment.playerId)
    }
    return ids
  }

  /** Sends each socket the events it may see and its own snapshot. Private events reach only their player. */
  private broadcastUpdate(events: RoomEvent[], except?: WebSocket): void {
    if (!this.room) return
    const connected = this.connectedPlayers(except)
    for (const socket of this.state.getWebSockets()) {
      if (socket === except) continue
      const attachment = socket.deserializeAttachment() as SocketAttachment | null
      if (!attachment) continue
      this.send(socket, {
        type: 'room.update',
        sequence: this.room.sequence,
        events: eventsFor(events, attachment.playerId),
        snapshot: snapshotFor(this.room, attachment.playerId, connected),
      })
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

  private rememberCommand(receiptKey: string): void {
    if (!this.room) return
    this.room.processedCommandIds.push(receiptKey)
    this.room.processedCommandIds = this.room.processedCommandIds.slice(-MAX_COMMAND_RECEIPTS)
  }

  private async persist(): Promise<void> {
    if (!this.room) return
    this.room.tickets = this.room.tickets.filter((ticket) => ticket.expiresAt > Date.now())
    this.room.lastActivityAt = Date.now()
    await this.state.storage.put(ROOM_KEY, this.room)
    await this.scheduleAlarm()
  }

  private sendError(socket: WebSocket, commandId: string | undefined, code: string, message: string): void {
    this.send(socket, { type: 'command.error', ...(commandId ? { commandId } : {}), code, message, sequence: this.room?.sequence ?? 0 })
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    try {
      socket.send(JSON.stringify(message))
    } catch (error) {
      console.warn('Could not send WebSocket message', error)
    }
  }
}

function newPlayer(name: string): StoredPlayer {
  return {
    id: crypto.randomUUID(),
    name,
    normalizedName: playerNameKey(name),
    ready: false,
    joinedAt: new Date().toISOString(),
    resumeToken: randomToken(),
    skipWhileAway: false,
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
