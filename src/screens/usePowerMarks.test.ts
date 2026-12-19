import { describe, expect, it } from 'vitest'
import type { RoomEvent } from '../../shared/protocol'
import { glowTargets, markText, nextMarks, nextSwapTags, powerTargets } from './usePowerMarks'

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

describe('swap tags', () => {
  const seven = { id: 'x', value: '7', suit: '♥' }
  const swapped = (playerId: string, slotId: string) => all({ type: 'card-swapped', playerId, slotId, discarded: seven })

  it('tags the exact position a player swapped a drawn card into, and glows it gold', () => {
    const tags = nextSwapTags({}, [swapped('b', 's2')])
    expect(tags).toEqual({ 'b:s2': { ownerId: 'b' } })
    expect(glowTargets(swapped('b', 's2'))).toEqual([{ ref: { playerId: 'b', slotId: 's2' }, kind: 'swap' }])
    expect(glowTargets(all({ type: 'card-peeked', playerId: 'b', target: { playerId: 'a', slotId: 's1' } }))).toEqual([{ ref: { playerId: 'a', slotId: 's1' }, kind: 'power' }])
  })

  it('keeps the tag through the swapper’s next turn, then clears it', () => {
    // b swaps during their own turn; the tag must survive the other turns and b's next one
    let tags = nextSwapTags({}, [all({ type: 'turn-started', playerId: 'b', turnNumber: 2 }), swapped('b', 's2')])
    tags = nextSwapTags(tags, [all({ type: 'turn-started', playerId: 'c', turnNumber: 3 }), all({ type: 'turn-started', playerId: 'a', turnNumber: 4 })])
    expect(Object.keys(tags)).toEqual(['b:s2'])
    tags = nextSwapTags(tags, [all({ type: 'turn-started', playerId: 'b', turnNumber: 5 })])
    expect(Object.keys(tags)).toEqual(['b:s2'])
    expect(nextSwapTags(tags, [all({ type: 'turn-started', playerId: 'c', turnNumber: 6 })])).toEqual({})
  })

  it('moves the tag when the same player swaps again, keeping each on its own lifetime', () => {
    let tags = nextSwapTags({}, [swapped('b', 's0'), all({ type: 'turn-started', playerId: 'a', turnNumber: 3 }), all({ type: 'turn-started', playerId: 'b', turnNumber: 4 }), swapped('b', 's1')])
    expect(Object.keys(tags).sort()).toEqual(['b:s0', 'b:s1'])
    tags = nextSwapTags(tags, [all({ type: 'turn-started', playerId: 'a', turnNumber: 5 })])
    expect(Object.keys(tags)).toEqual(['b:s1'])
    // swapping into a tagged position replaces it with a fresh tag
    expect(nextSwapTags({ 'b:s1': { ownerId: 'b', ownerTurnStarted: true } }, [swapped('b', 's1')])).toEqual({ 'b:s1': { ownerId: 'b' } })
  })

  it('clears a stale tag when that position is matched, given away, swapped by a power, or refilled', () => {
    const tags = nextSwapTags({}, [swapped('b', 's0'), swapped('c', 's1'), swapped('a', 's2'), swapped('b', 's3'), swapped('c', 's4')])
    const after = nextSwapTags(tags, [
      all({ type: 'match-attempted', playerId: 'a', target: { playerId: 'b', slotId: 's0' }, card: seven, correct: true }),
      all({ type: 'card-given', giverId: 'c', slotId: 's1', recipientId: 'a' }),
      all({ type: 'queen-swapped', playerId: 'c', first: { playerId: 'a', slotId: 's2' }, second: { playerId: 'c', slotId: 's9' } }),
      all({ type: 'card-placed', playerId: 'b', slotId: 's3', row: 1, column: 1, newPosition: false }),
    ])
    expect(Object.keys(after)).toEqual(['c:s4'])
    // a wrong guess or a peek leaves the new card where it was
    const kept = nextSwapTags(tags, [
      all({ type: 'match-attempted', playerId: 'a', target: { playerId: 'b', slotId: 's0' }, card: seven, correct: false }),
      all({ type: 'card-peeked', playerId: 'a', target: { playerId: 'c', slotId: 's4' } }),
    ])
    expect(Object.keys(kept)).toHaveLength(5)
  })

  it('does not let a peek on a freshly swapped card drop either note', () => {
    const events = [swapped('b', 's2'), all({ type: 'card-peeked', playerId: 'c', target: { playerId: 'b', slotId: 's2' } })]
    expect(Object.keys(nextSwapTags({}, events))).toEqual(['b:s2'])
    expect(nextMarks({}, events)['b:s2'].kind).toBe('peeked')
  })

  it('starts every new game with no tags or marks', () => {
    const dealt = all({ type: 'game-started', seatOrder: ['a', 'b', 'c'], startingPlayerId: 'a', handSize: 4, deckCount: 1 })
    expect(nextSwapTags({ 'b:s2': { ownerId: 'b' } }, [dealt])).toEqual({})
    expect(nextMarks({ 'a:s1': { actorId: 'b', ownerId: 'a', kind: 'peeked' } }, [dealt])).toEqual({})
  })
})
