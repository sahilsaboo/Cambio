import { describe, expect, it } from 'vitest'
import type { RoomEvent } from '../../shared/protocol'
import { markText, nextMarks, powerTargets } from './usePowerMarks'

const all = <T extends object>(event: T) => ({ audience: 'all', ...event }) as unknown as RoomEvent
const names: Record<string, string> = { a: 'Sahil', b: 'Mia', c: 'Noor' }

describe('power marks', () => {
  it('marks a card another player peeked, but not your own peek', () => {
    const marks = nextMarks({}, [
      all({ type: 'card-peeked', playerId: 'b', target: { playerId: 'a', slotId: 's1' } }),
      all({ type: 'card-peeked', playerId: 'c', target: { playerId: 'c', slotId: 's0' } }),
    ])
    expect(marks).toEqual({ 'a:s1': { actorId: 'b', ownerId: 'a', kind: 'peeked' } })
    expect(markText(marks['a:s1'], (id) => names[id])).toBe('Mia peeked')
  })

  it('marks both positions of a Queen swap, skipping the actor’s own card', () => {
    const marks = nextMarks({}, [all({ type: 'queen-swapped', playerId: 'b', first: { playerId: 'b', slotId: 's0' }, second: { playerId: 'a', slotId: 's2' } })])
    expect(Object.keys(marks)).toEqual(['a:s2'])
    expect(markText(marks['a:s2'], (id) => names[id])).toBe('Swapped by Mia')
  })

  it('turns a black-King look into a swap mark when the cards are swapped', () => {
    const first = { playerId: 'a', slotId: 's0' }
    const second = { playerId: 'c', slotId: 's3' }
    const looked = nextMarks({}, [all({ type: 'king-selected', playerId: 'b', first, second })])
    expect(looked['a:s0'].kind).toBe('looked')
    const swapped = nextMarks(looked, [all({ type: 'king-resolved', playerId: 'b', swapped: true, first, second })])
    expect([swapped['a:s0'].kind, swapped['c:s3'].kind]).toEqual(['swapped', 'swapped'])
    const kept = nextMarks(looked, [all({ type: 'king-resolved', playerId: 'b', swapped: false, first, second })])
    expect(kept['a:s0'].kind).toBe('looked')
  })

  it('keeps a mark through the owner’s next turn, then clears it', () => {
    const marks = nextMarks({}, [
      all({ type: 'card-peeked', playerId: 'b', target: { playerId: 'a', slotId: 's1' } }),
      all({ type: 'card-peeked', playerId: 'b', target: { playerId: 'c', slotId: 's1' } }),
      // a's turn starts right after b's peek: the mark must still be visible during it
      all({ type: 'turn-started', playerId: 'a', turnNumber: 4 }),
    ])
    expect(Object.keys(marks)).toEqual(['a:s1', 'c:s1'])
    expect(Object.keys(nextMarks(marks, [all({ type: 'turn-started', playerId: 'c', turnNumber: 5 })]))).toEqual(['c:s1'])
  })

  it('clears a mark when the position changes', () => {
    const marks = nextMarks({}, [
      all({ type: 'card-peeked', playerId: 'b', target: { playerId: 'a', slotId: 's1' } }),
      all({ type: 'card-peeked', playerId: 'b', target: { playerId: 'c', slotId: 's1' } }),
    ])
    expect(Object.keys(nextMarks(marks, [all({ type: 'card-swapped', playerId: 'c', slotId: 's1', discarded: { id: 'x', value: '2', suit: '♠' } })]))).toEqual(['a:s1'])
  })

  it('lists glow targets for every power event', () => {
    expect(powerTargets(all({ type: 'card-peeked', playerId: 'b', target: { playerId: 'a', slotId: 's1' } }))).toHaveLength(1)
    expect(powerTargets(all({ type: 'king-resolved', playerId: 'b', swapped: false, first: { playerId: 'a', slotId: 's0' }, second: { playerId: 'c', slotId: 's0' } }))).toHaveLength(0)
    expect(powerTargets(all({ type: 'turn-started', playerId: 'a', turnNumber: 1 }))).toHaveLength(0)
  })
})
