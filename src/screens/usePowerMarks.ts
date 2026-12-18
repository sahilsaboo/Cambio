/**
 * Tracks which cards another player's power just touched, so the table can show it.
 *
 * - Glow: every player briefly sees the targeted cards of a peek, Queen swap, or
 *   black-King look/swap.
 * - Mark: a lasting note on the touched position ("Mia peeked", "Swapped by Mia")
 *   that stays through the card owner's next turn (often the very next turn),
 *   or until the position changes again. The table shows marks only on the
 *   viewer's own board.
 */

import { useCallback, useRef, useState } from 'react'
import type { CardRef, PlayerId } from '../../shared/engine/types'
import type { RoomEvent } from '../../shared/protocol'
import { revealKey, slotsTouched } from './tableText'

const GLOW_MS = 4000

export type PowerMarkKind = 'peeked' | 'swapped' | 'looked'

export interface PowerMark {
  actorId: PlayerId
  ownerId: PlayerId
  kind: PowerMarkKind
  /** Set once the owner's next turn has started; the mark clears when the following turn starts. */
  ownerTurnStarted?: boolean
}

export function usePowerMarks() {
  const [marks, setMarks] = useState<Record<string, PowerMark>>({})
  const [glows, setGlows] = useState<Record<string, number>>({})
  const glowCounter = useRef(0)

  const handleEvents = useCallback((events: RoomEvent[]) => {
    // Work out what each event does first; React may run state updaters later.
    const glowing = events.flatMap(powerTargets)
    setMarks((current) => nextMarks(current, events))

    if (glowing.length === 0) return
    glowCounter.current += 1
    const id = glowCounter.current
    setGlows((current) => ({ ...current, ...Object.fromEntries(glowing.map((ref) => [revealKey(ref), id])) }))
    window.setTimeout(() => setGlows((current) => {
      const next = { ...current }
      for (const [key, value] of Object.entries(next)) if (value === id) delete next[key]
      return next
    }), GLOW_MS)
  }, [])

  return { marks, glows, handleEvents }
}

/** Applies a batch of room events to the lasting marks. Pure, for testing. */
export function nextMarks(current: Record<string, PowerMark>, events: RoomEvent[]): Record<string, PowerMark> {
  const next = { ...current }
  for (const event of events) {
    // A position that changes again no longer holds the marked card.
    for (const ref of slotsTouched(event)) delete next[revealKey(ref)]
    if (event.type === 'turn-started') {
      for (const [key, entry] of Object.entries(next)) {
        if (entry.ownerId === event.playerId) next[key] = { ...entry, ownerTurnStarted: true }
        else if (entry.ownerTurnStarted) delete next[key]
      }
    }
    const power = markOf(event)
    if (!power) continue
    for (const ref of powerTargets(event)) {
      if (ref.playerId !== power.actorId) next[revealKey(ref)] = { actorId: power.actorId, ownerId: ref.playerId, kind: power.kind }
    }
  }
  return next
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
