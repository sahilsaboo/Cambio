/**
 * Keeps one player connected to one room.
 *
 * Flow: POST /join (with the saved resume token) → single-use socket ticket →
 * WebSocket. On any unexpected close it waits briefly and repeats the flow,
 * so refreshes and network blips return the player to the same seat.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClientCommand, RoomEvent, RoomSnapshot, ServerMessage } from '../../shared/protocol'
import { ApiError, joinRoom } from './api'
import { REALTIME_WS_URL } from './config'
import { clearSession, savedSession, saveSession } from './session'

/** Matches CLOSE_REMOVED on the server. */
const CLOSE_REMOVED = 4001
const COMMAND_TIMEOUT_MS = 10_000

export type ConnectionStatus = 'connecting' | 'open' | 'reconnecting' | 'removed' | 'failed'

export class CommandError extends Error {
  constructor(public code: string, message: string) {
    super(message)
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type CommandInput = DistributiveOmit<ClientCommand, 'commandId'>

interface Pending {
  resolve: () => void
  reject: (error: CommandError) => void
  timer: number
}

export interface RoomConnection {
  status: ConnectionStatus
  /** Why the connection failed or the player was removed. */
  statusMessage: string | null
  playerId: string | null
  snapshot: RoomSnapshot | null
  /** Sends a command; resolves on ack, rejects with the server's reason. */
  send: (command: CommandInput) => Promise<void>
}

export function useRoom(roomCode: string, playerName: string, onEvents?: (events: RoomEvent[]) => void): RoomConnection {
  const [status, setStatus] = useState<ConnectionStatus>('connecting')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [playerId, setPlayerId] = useState<string | null>(null)
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null)
  const socketRef = useRef<WebSocket | null>(null)
  const pendingRef = useRef(new Map<string, Pending>())
  const onEventsRef = useRef(onEvents)

  useEffect(() => {
    onEventsRef.current = onEvents
  }, [onEvents])

  useEffect(() => {
    let disposed = false
    let retryTimer: number | undefined
    let attempt = 0
    const pending = pendingRef.current

    const failAllPending = (message: string) => {
      for (const [id, entry] of pending) {
        window.clearTimeout(entry.timer)
        entry.reject(new CommandError('DISCONNECTED', message))
        pending.delete(id)
      }
    }

    const handleMessage = (message: ServerMessage) => {
      if ('snapshot' in message) setSnapshot(message.snapshot)
      if (message.type === 'session.ready') {
        setPlayerId(message.playerId)
        setStatus('open')
        setStatusMessage(null)
        attempt = 0
      }
      if (message.type === 'room.update' && message.events.length > 0) onEventsRef.current?.(message.events)
      if ((message.type === 'command.ack' || message.type === 'command.error') && message.commandId) {
        const entry = pending.get(message.commandId)
        if (!entry) return
        window.clearTimeout(entry.timer)
        pending.delete(message.commandId)
        if (message.type === 'command.ack') entry.resolve()
        else entry.reject(new CommandError(message.code, message.message))
      }
    }

    const scheduleRetry = () => {
      if (disposed) return
      setStatus('reconnecting')
      attempt += 1
      const delay = Math.min(1000 * 2 ** (attempt - 1), 10_000)
      retryTimer = window.setTimeout(connect, delay)
    }

    async function connect() {
      if (disposed) return
      const saved = savedSession(roomCode)
      let session
      try {
        session = await joinRoom(roomCode, playerName, saved?.playerName === playerName ? saved.resumeToken : undefined)
      } catch (error) {
        if (disposed) return
        const permanent = error instanceof ApiError && error.code !== 'NETWORK' && error.code !== 'HTTP_ERROR'
        if (permanent) {
          setStatus('failed')
          setStatusMessage(error.message)
          return
        }
        setStatusMessage(error instanceof Error ? error.message : 'Connection failed.')
        scheduleRetry()
        return
      }
      if (disposed) return
      saveSession(roomCode, { playerName: session.playerName, resumeToken: session.resumeToken })

      const socket = new WebSocket(
        `${REALTIME_WS_URL}/api/rooms/${roomCode}/socket?ticket=${encodeURIComponent(session.socketTicket)}&clientId=${crypto.randomUUID()}`,
      )
      socketRef.current = socket
      socket.onmessage = (event) => {
        try {
          handleMessage(JSON.parse(event.data as string) as ServerMessage)
        } catch (error) {
          console.warn('Ignoring unreadable server message', error)
        }
      }
      socket.onclose = (event) => {
        if (socketRef.current === socket) socketRef.current = null
        failAllPending('Connection lost. Try again in a moment.')
        if (disposed) return
        if (event.code === CLOSE_REMOVED) {
          clearSession(roomCode)
          setStatus('removed')
          setStatusMessage(event.reason || 'You are no longer in this room.')
          return
        }
        scheduleRetry()
      }
    }

    // Status starts as 'connecting'; callers remount (key by room code) to switch rooms.
    connect()
    return () => {
      disposed = true
      window.clearTimeout(retryTimer)
      failAllPending('Left the room.')
      socketRef.current?.close(1000, 'Client closed')
      socketRef.current = null
    }
  }, [roomCode, playerName])

  const send = useCallback((command: CommandInput) => new Promise<void>((resolve, reject) => {
    const socket = socketRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      reject(new CommandError('DISCONNECTED', 'Not connected to the room yet.'))
      return
    }
    const commandId = crypto.randomUUID()
    const timer = window.setTimeout(() => {
      pendingRef.current.delete(commandId)
      reject(new CommandError('TIMEOUT', 'The server did not respond. Try again.'))
    }, COMMAND_TIMEOUT_MS)
    pendingRef.current.set(commandId, { resolve, reject, timer })
    socket.send(JSON.stringify({ ...command, commandId }))
  }), [])

  return { status, statusMessage, playerId, snapshot, send }
}
