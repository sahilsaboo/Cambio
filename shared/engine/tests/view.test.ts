import { describe, expect, it } from 'vitest'
import { createSeededRng } from '../cards'
import { applyGameCommand } from '../reducer'
import { createGame } from '../setup'
import type { GameCommand, GameState } from '../types'
import { eventsFor, viewFor } from '../view'
import { run, scenario } from './helpers'

/** IDs of every card a viewer must not be able to see. */
function hiddenCardIds(state: GameState, viewerId: string | null): string[] {
  const ids = [
    ...Object.values(state.players).flatMap((player) => [
      ...player.slots.flatMap((slot) => (slot.card ? [slot.card.id] : [])),
      ...player.pendingCards.map((card) => card.id),
    ]),
    ...state.drawPile.map((card) => card.id),
  ]
  const held = state.turn.held
  if (held && held.source === 'deck' && state.round.currentPlayerId !== viewerId) ids.push(held.card.id)
  return ids
}

function expectNoLeaks(state: GameState): void {
  for (const viewerId of [...state.seatOrder, null]) {
    const json = JSON.stringify(viewFor(state, viewerId))
    for (const id of hiddenCardIds(state, viewerId)) expect(json).not.toContain(`"${id}"`)
  }
}

describe('viewFor', () => {
  it('never exposes face-down cards or the draw pile', () => {
    const { state } = createGame(
      { gameId: 'g', playerIds: ['a', 'b', 'c', 'd'], startingPlayerId: 'a', config: { handSize: 6, deckCount: 1 } },
      createSeededRng(3),
    )
    expectNoLeaks(state)
    const view = viewFor(state, 'a')
    expect(view.players[0].slots[0]).toEqual({ id: 's0', row: 0, column: 0, hasCard: true })
    expect(view.drawPileCount).toBe(52 - 24 - 1)
    expect(view.discardPile).toHaveLength(1)
    expect(view.turnStage).toBe('awaiting-draw')
  })

  it('shows a card drawn from the deck only to the drawer', () => {
    const { state } = run(scenario({ hands: { a: ['2H', '3H'], b: ['2S', '3S'] }, draw: ['QD'] }), { type: 'draw-deck', actorId: 'a' })
    expect(viewFor(state, 'a').held?.card?.value).toBe('Q')
    expect(viewFor(state, 'b').held).toEqual({ playerId: 'a', source: 'deck', card: null })
    expectNoLeaks(state)
  })

  it('shows a card taken from the discard pile to everyone', () => {
    const { state } = run(scenario({ hands: { a: ['2H', '3H'], b: ['2S', '3S'] }, discard: ['9C'] }), { type: 'take-discard', actorId: 'a' })
    expect(viewFor(state, 'b').held?.card?.value).toBe('9')
  })

  it('hides pending penalty cards, even from their owner', () => {
    const start = run(scenario({ hands: { a: ['2H', '3H'], b: ['2S', '3S'] }, draw: ['5C', '9D'] }),
      { type: 'draw-deck', actorId: 'a' },
      { type: 'discard-held', actorId: 'a' },
    ).state
    const { state } = run(start, { type: 'match', actorId: 'b', windowId: start.matchingWindow!.id, target: { playerId: 'b', slotId: 's0' } })
    expect(viewFor(state, 'b').players[1].pendingCardCount).toBe(1)
    expectNoLeaks(state)
  })

  it('reveals every hand once the round is scored', () => {
    const { state } = run(scenario({ hands: { a: ['2H', '3H'], b: ['2S', '3S'] }, draw: ['4C'] }),
      { type: 'call-cambio', actorId: 'a' },
      { type: 'draw-deck', actorId: 'b' },
      { type: 'discard-held', actorId: 'b' },
      { type: 'mark-done', actorId: 'b' },
    )
    const view = viewFor(state, 'b')
    expect(view.phase).toBe('ended')
    expect(view.result?.hands.a.map((card) => card.value)).toEqual(['2', '3'])
  })

  it('stays leak-free across a long random game', () => {
    const rng = createSeededRng(99)
    let state = createGame(
      { gameId: 'g', playerIds: ['a', 'b', 'c'], startingPlayerId: 'a', config: { handSize: 4, deckCount: 1 } },
      rng,
    ).state
    for (let step = 0; step < 60 && !state.result; step += 1) {
      const actorId = state.round.currentPlayerId ?? state.seatOrder[0]
      const attempts: GameCommand[] = [
        { type: 'draw-deck', actorId },
        { type: 'skip-power', actorId },
        { type: 'discard-held', actorId },
        { type: 'swap-held', actorId, slotId: 's0' },
        { type: 'mark-done', actorId: 'b' },
        { type: 'mark-done', actorId: 'c' },
        { type: 'mark-done', actorId: 'a' },
        ...(step === 30 ? [{ type: 'call-cambio', actorId } as const] : []),
      ]
      for (const command of step === 30 ? [...attempts].reverse() : attempts) {
        const result = applyGameCommand(state, command, rng)
        if (result.ok) {
          state = result.state
          break
        }
      }
      expectNoLeaks(state)
    }
  })
})

describe('eventsFor', () => {
  it('filters private events to their audience', () => {
    const { events } = run(scenario({ hands: { a: ['2H', '3H'], b: ['2S', '3S'] }, draw: ['QD'] }), { type: 'draw-deck', actorId: 'a' })
    expect(eventsFor(events, 'a').some((event) => event.type === 'held-card')).toBe(true)
    expect(eventsFor(events, 'b').some((event) => event.type === 'held-card')).toBe(false)
    expect(eventsFor(events, null).some((event) => event.type === 'held-card')).toBe(false)
  })
})
