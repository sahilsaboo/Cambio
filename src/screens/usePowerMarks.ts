/**
 * Tracks which cards another player's power just touched, so the table can show it.
 *
 * - Glow: every player briefly sees the targeted cards of a peek, Queen swap, or
 *   black-King look/swap.
 * - Mark: a lasting note on the touched position ("Mia peeked", "Swapped by Mia")
 *   that stays through the card owner's next turn (often the very next turn),
 *   or until the position changes again. The table shows marks only on the
 *   viewer's own board.
 *
 * Also tracks where a player swapped a drawn card into their own board, so
 * everyone else can see which position holds the new card: a brief gold glow
 * plus a "New" tag with the same lifetime as a mark. Kept apart from power
 * marks because both can apply to one position (a peek at a freshly swapped
 * card), and the table shows them on different boards.
 */

import { useCallback, useRef, useState } from 'react'
import type { CardRef, PlayerId } from '../../shared/engine/types'
import type { RoomEvent } from '../../shared/protocol'
import { revealKey, slotsTouched } from './tableText'

const GLOW_MS = 4000

export type PowerMarkKind = 'peeked' | 'swapped' | 'looked'

/** Something shown on a position until its owner's next turn ends. */
interface Lasting {
  ownerId: PlayerId
  /** Set once the owner's next turn has started; it clears when the following turn starts. */
  ownerTurnStarted?: boolean
}

export interface PowerMark extends Lasting {
  actorId: PlayerId
  kind: PowerMarkKind
}

/** A position its owner just swapped a drawn card into. */
export type SwapTag = Lasting

export type GlowKind = 'power' | 'swap'

export interface Glow {
  /** Which batch started it, so its timeout clears only its own glows. */
  id: number
  kind: GlowKind
}

export function usePowerMarks() {
  const [marks, setMarks] = useState<Record<string, PowerMark>>({})
  const [swapTags, setSwapTags] = useState<Record<string, SwapTag>>({})
  const [glows, setGlows] = useState<Record<string, Glow>>({})
  const glowCounter = useRef(0)

  const handleEvents = useCallback((events: RoomEvent[]) => {
    // Work out what each event does first; React may run state updaters later.
    const glowing = events.flatMap(glowTargets)
    setMarks((current) => nextMarks(current, events))
    setSwapTags((current) => nextSwapTags(current, events))

    if (glowing.length === 0) return
    glowCounter.current += 1
    const id = glowCounter.current
    setGlows((current) => ({ ...current, ...Object.fromEntries(glowing.map(({ ref, kind }) => [revealKey(ref), { id, kind }])) }))
    window.setTimeout(() => setGlows((current) => {
      const next = { ...current }
      for (const [key, value] of Object.entries(next)) if (value.id === id) delete next[key]
      return next
    }), GLOW_MS)
  }, [])

  return { marks, swapTags, glows, handleEvents }
}

/** Ages lasting marks or tags by one event, in place. */
function age<T extends Lasting>(next: Record<string, T>, event: RoomEvent) {
  // Slot IDs repeat from game to game, so nothing carries over to a new deal.
  if (event.type === 'game-started') {
    for (const key of Object.keys(next)) delete next[key]
    return
  }
  // A position that changes again no longer holds the marked card.
  for (const ref of slotsTouched(event)) delete next[revealKey(ref)]
  if (event.type === 'turn-started') {
    for (const [key, entry] of Object.entries(next)) {
      if (entry.ownerId === event.playerId) next[key] = { ...entry, ownerTurnStarted: true }
      else if (entry.ownerTurnStarted) delete next[key]
    }
  }
}

/** Applies a batch of room events to the lasting marks. Pure, for testing. */
export function nextMarks(current: Record<string, PowerMark>, events: RoomEvent[]): Record<string, PowerMark> {
  const next = { ...current }
  for (const event of events) {
    age(next, event)
    const power = markOf(event)
    if (!power) continue
    for (const ref of powerTargets(event)) {
      if (ref.playerId !== power.actorId) next[revealKey(ref)] = { actorId: power.actorId, ownerId: ref.playerId, kind: power.kind }
    }
  }
  return next
}

/** Applies a batch of room events to the swap tags. Pure, for testing. */
export function nextSwapTags(current: Record<string, SwapTag>, events: RoomEvent[]): Record<string, SwapTag> {
  const next = { ...current }
  for (const event of events) {
    age(next, event)
    if (event.type === 'card-swapped') next[revealKey({ playerId: event.playerId, slotId: event.slotId })] = { ownerId: event.playerId }
  }
  return next
}

/** Positions that glow briefly after an event, and why. */
export function glowTargets(event: RoomEvent): Array<{ ref: CardRef; kind: GlowKind }> {
  if (event.type === 'card-swapped') return [{ ref: { playerId: event.playerId, slotId: event.slotId }, kind: 'swap' }]
  return powerTargets(event).map((ref) => ({ ref, kind: 'power' }))
}

/** Cards a power event targets (all of them glow for everyone). */
export function powerTargets(event: RoomEvent): CardRef[] {
  if (event.type === 'card-peeked') return [event.target]
  if (event.type === 'queen-swapped' || event.type === 'king-selected') return [event.first, event.second]
  if (event.type === 'king-resolved' && event.swapped) return [event.first, event.second]
  return []
}

function markOf(event: RoomEvent): { actorId: PlayerId; kind: PowerMarkKind } | null {
  if (event.type === 'card-peeked') return { actorId: event.playerId, kind: 'peeked' }
  if (event.type === 'king-selected') return { actorId: event.playerId, kind: 'looked' }
  if (event.type === 'queen-swapped' || (event.type === 'king-resolved' && event.swapped)) return { actorId: event.playerId, kind: 'swapped' }
  return null
}

export function markText(mark: PowerMark, nameOf: (id: PlayerId) => string): string {
  const name = nameOf(mark.actorId)
  if (mark.kind === 'peeked') return `${name} peeked`
  if (mark.kind === 'looked') return `${name} looked`
  return `Swapped by ${name}`
}
