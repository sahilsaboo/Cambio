import type { ClientCommand } from './protocol'
import type { StoredRoom } from './types'

export type PublicTransition = {
  eventType: string
  eventPayload: unknown
  nextGame: unknown
}

export type PrivateReveal = {
  playerId: string
  slotId: string
  rank: string
  suit: string
}

export type EngineResult<T> = { ok: true; value: T } | { ok: false; code: 'INVALID_ACTION' | 'RULES_ENGINE_NOT_READY'; message: string }

/**
 * Integration boundary for the shared authoritative rules reducer.
 *
 * The room transport deliberately refuses game actions until that reducer is
 * connected. This prevents a client from becoming authoritative by accident.
 */
export function applyGameAction(
  _room: StoredRoom,
  _actorPlayerId: string,
  _action: Extract<ClientCommand, { type: 'game.action' }>['action'],
): EngineResult<PublicTransition> {
  void _room
  void _actorPlayerId
  void _action
  return { ok: false, code: 'RULES_ENGINE_NOT_READY', message: 'The shared authoritative game reducer has not been connected yet.' }
}

/**
 * Called inside the Durable Object's serialized command queue. A future rules
 * reducer must validate the window, target card, caller protection, penalty,
 * and resulting discard before returning a transition. This is the single
 * atomic boundary used to resolve simultaneous match attempts.
 */
export function applyMatchClaim(
  _room: StoredRoom,
  _actorPlayerId: string,
  _command: Extract<ClientCommand, { type: 'match.claim' }>,
): EngineResult<PublicTransition> {
  void _room
  void _actorPlayerId
  void _command
  return { ok: false, code: 'RULES_ENGINE_NOT_READY', message: 'Matching is reserved for the authoritative rules reducer.' }
}

/** Private card identities returned here are sent only to the acting socket. */
export function resolvePrivateReveal(
  _room: StoredRoom,
  _actorPlayerId: string,
  _command: Extract<ClientCommand, { type: 'private.reveal.request' }>,
): EngineResult<PrivateReveal[]> {
  void _room
  void _actorPlayerId
  void _command
  return { ok: false, code: 'RULES_ENGINE_NOT_READY', message: 'Private reveals are reserved for the authoritative rules reducer.' }
}
