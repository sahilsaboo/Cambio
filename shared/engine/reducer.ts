/**
 * The authoritative card engine: one command in, a new state and events out.
 *
 * Pure apart from the injected `rng`. The input state is never mutated; each
 * command works on a deep copy, so a rejected command leaves nothing behind.
 * Turn order and Cambio are delegated to `round.ts`.
 */

import { powerOf, shuffle, type Card, type Rng } from './cards'
import { applyRoundCommand, type PlayerId, type RoundCommand, type RoundEvent } from './round'
import { scoreRound } from './scoring'
import type {
  CardRef,
  GameCommand,
  GameError,
  GameErrorCode,
  GameEvent,
  GameEventBody,
  GamePhase,
  GameState,
  GameTransition,
  PlayerState,
  Slot,
} from './types'

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

export function gamePhase(state: GameState): GamePhase {
  if (state.result) return 'ended'
  if (state.round.phase === 'ended') return 'done-window'
  return state.round.phase
}

/** The Cambio caller's cards cannot be touched once Cambio is called. */
export function isProtected(state: GameState, playerId: PlayerId): boolean {
  return state.round.callerId === playerId && state.round.phase !== 'playing'
}

/** Face-down cards a player holds, counting unplaced cards and cards they are owed. */
export function cardCount(state: GameState, playerId: PlayerId): number {
  const player = state.players[playerId]
  if (!player) return 0
  const onBoard = player.slots.filter((slot) => slot.card).length
  const owed = state.pendingGives.filter((give) => give.recipientId === playerId).length
  return onBoard + player.pendingCards.length + owed
}

export function applyGameCommand(state: GameState, command: GameCommand, rng: Rng): GameTransition {
  if (state.result) return { ok: false, error: { code: 'GAME_OVER', message: 'This game has already been scored.' } }
  const ctx = new Context(structuredClone(state), rng)
  const error = dispatch(ctx, command)
  if (error) return { ok: false, error }
  normalize(ctx)
  ctx.state.revision += 1
  return { ok: true, state: ctx.state, events: ctx.events }
}

type Failure = GameError | null

class Context {
  events: GameEvent[] = []
  private roundCommandCounter = 0
  constructor(public state: GameState, public rng: Rng) {}

  emit(body: GameEventBody, audience: 'all' | PlayerId = 'all'): void {
    this.events.push({ ...body, audience } as GameEvent)
  }

  /** Applies a turn-order command and translates its events. Returns an error message on failure. */
  round(input: DistributiveOmit<RoundCommand, 'commandId' | 'expectedRevision'>): Failure {
    const before = this.state.round
    const command = {
      ...input,
      commandId: `${this.state.revision}:${(this.roundCommandCounter += 1)}`,
      expectedRevision: before.revision,
    } as RoundCommand
    const result = applyRoundCommand(before, command)
    if (!result.ok) {
      const code: GameErrorCode = result.error.code === 'TOO_FEW_PLAYERS'
        ? 'TOO_FEW_PLAYERS'
        : result.error.code === 'PLAYER_PROTECTED' ? 'TARGET_PROTECTED' : 'INVALID_STAGE'
      return { code, message: result.error.message }
    }
    this.state.round = result.state
    for (const event of result.events) this.translateRoundEvent(event)
    const after = this.state.round
    if (after.currentPlayerId && (after.currentPlayerId !== before.currentPlayerId || after.turnNumber !== before.turnNumber)) {
      this.emit({ type: 'turn-started', playerId: after.currentPlayerId, turnNumber: after.turnNumber })
    }
    return null
  }

  private translateRoundEvent(event: RoundEvent): void {
    if (event.type === 'turn-skipped') this.emit({ type: 'turn-skipped', playerId: event.playerId })
    if (event.type === 'cambio-called') this.emit({ type: 'cambio-called', callerId: event.callerId, automatic: event.automatic })
    if (event.type === 'round-ended') this.emit({ type: 'final-turns-ended', callerId: event.callerId })
  }
}

function fail(code: GameErrorCode, message: string): GameError {
  return { code, message }
}

function dispatch(ctx: Context, command: GameCommand): Failure {
  switch (command.type) {
    case 'draw-deck': return drawDeck(ctx, command.actorId)
    case 'take-discard': return takeDiscard(ctx, command.actorId)
    case 'swap-held': return swapHeld(ctx, command.actorId, command.slotId)
    case 'discard-held': return discardHeld(ctx, command.actorId)
    case 'call-cambio': return callCambio(ctx, command.actorId)
    case 'peek-own': return peekOwn(ctx, command.actorId, command.slotId)
    case 'peek-opponent': return peekOpponent(ctx, command.actorId, command.target)
    case 'queen-swap': return queenSwap(ctx, command.actorId, command.first, command.second)
    case 'king-look': return kingLook(ctx, command.actorId, command.first, command.second)
    case 'king-decide': return kingDecide(ctx, command.actorId, command.swap)
    case 'skip-power': return skipPower(ctx, command.actorId)
    case 'match': return match(ctx, command.actorId, command.windowId, command.target)
    case 'give-card': return giveCard(ctx, command.actorId, command.slotId)
    case 'place-card': return placeCard(ctx, command.actorId, command.placement)
    case 'mark-done': return markDone(ctx, command.actorId)
    case 'host-forfeit-turn': return forfeitTurn(ctx, command.playerId)
    case 'host-resolve-pending': return resolvePending(ctx, command.playerId)
    case 'host-remove-player': return removePlayer(ctx, command.playerId)
  }
}

// ---------------------------------------------------------------------------
// Shared helpers

function seated(ctx: Context, playerId: PlayerId): PlayerState | null {
  return ctx.state.seatOrder.includes(playerId) ? ctx.state.players[playerId] : null
}

function findSlot(player: PlayerState, slotId: string): Slot | undefined {
  return player.slots.find((slot) => slot.id === slotId)
}

function filledSlot(ctx: Context, ref: CardRef): Slot | GameError {
  const player = seated(ctx, ref.playerId)
  if (!player) return fail('INVALID_TARGET', 'That player is not in this game.')
  const slot = findSlot(player, ref.slotId)
  if (!slot || !slot.card) return fail('INVALID_TARGET', 'There is no card in that position.')
  return slot
}

function isError(value: unknown): value is GameError {
  return typeof value === 'object' && value !== null && 'code' in value && 'message' in value
}

function owesGive(ctx: Context, playerId: PlayerId): boolean {
  return ctx.state.pendingGives.some((give) => give.giverId === playerId)
}

/** Draws from the top of the draw pile, reshuffling the discards (minus the top card) when empty. */
function drawOne(ctx: Context): Card | null {
  const { state } = ctx
  if (state.drawPile.length === 0) {
    if (state.discardPile.length <= 1) return null
    const top = state.discardPile.pop() as Card
    state.drawPile = shuffle(state.discardPile, ctx.rng)
    state.discardPile = [top]
    ctx.emit({ type: 'deck-reshuffled', drawPileCount: state.drawPile.length })
  }
  return state.drawPile.shift() ?? null
}

function canDraw(state: GameState): boolean {
  return state.drawPile.length > 0 || state.discardPile.length > 1
}

function openWindow(ctx: Context, card: Card): void {
  const id = ctx.state.nextWindowId
  ctx.state.nextWindowId += 1
  ctx.state.matchingWindow = { id, rank: card.value }
  ctx.emit({ type: 'matching-opened', windowId: id, rank: card.value })
}

function closeWindow(ctx: Context): void {
  if (!ctx.state.matchingWindow) return
  ctx.emit({ type: 'matching-closed', windowId: ctx.state.matchingWindow.id })
  ctx.state.matchingWindow = null
}

function endTurn(ctx: Context, skipNextPlayer = false): Failure {
  const actorId = ctx.state.round.currentPlayerId as PlayerId
  ctx.state.turn = { held: null, power: null }
  return ctx.round({ type: 'end-turn', actorId, skipNextPlayer })
}

function requireActivePhase(ctx: Context): Failure {
  const phase = gamePhase(ctx.state)
  if (phase !== 'playing' && phase !== 'final-turns') return fail('INVALID_PHASE', 'Turns are over for this round.')
  return null
}

function requireCurrent(ctx: Context, actorId: PlayerId): Failure {
  const phaseError = requireActivePhase(ctx)
  if (phaseError) return phaseError
  if (!seated(ctx, actorId)) return fail('NOT_A_PLAYER', 'You are not in this game.')
  if (ctx.state.round.currentPlayerId !== actorId) return fail('NOT_YOUR_TURN', 'It is not your turn.')
  return null
}

/** Checks for the start of a turn: before drawing or calling Cambio. */
function requireTurnStart(ctx: Context, actorId: PlayerId): Failure {
  const error = requireCurrent(ctx, actorId)
  if (error) return error
  if (ctx.state.round.turnStage !== 'start') return fail('INVALID_STAGE', 'You have already started this turn.')
  if (ctx.state.players[actorId].pendingCards.length > 0) return fail('MUST_PLACE_CARDS', 'Place your received cards before starting your turn.')
  if (owesGive(ctx, actorId)) return fail('MUST_GIVE_CARD', 'Give a card to the player you matched before starting your turn.')
  // Owed and unplaced cards change the boards, so no turn starts until every one is settled.
  if (ctx.state.pendingGives.length > 0) return fail('WAITING_FOR_GIVE', 'Waiting for a matched player to give their card.')
  if (ctx.state.seatOrder.some((id) => ctx.state.players[id].pendingCards.length > 0)) {
    return fail('WAITING_FOR_PLACEMENT', 'Waiting for a player to place a received card.')
  }
  return null
}

function requireHeld(ctx: Context, actorId: PlayerId): Failure {
  const error = requireCurrent(ctx, actorId)
  if (error) return error
  if (!ctx.state.turn.held) return fail('INVALID_STAGE', 'You are not holding a drawn card.')
  return null
}

function requirePower(ctx: Context, actorId: PlayerId, type?: string): Failure {
  const error = requireCurrent(ctx, actorId)
  if (error) return error
  const power = ctx.state.turn.power
  if (!power || (type && power.type !== type)) return fail('INVALID_STAGE', 'That power is not available right now.')
  return null
}

/** Validates a power target: a real card, not the protected caller. */
function powerTarget(ctx: Context, ref: CardRef): Slot | GameError {
  if (isProtected(ctx.state, ref.playerId)) return fail('TARGET_PROTECTED', 'The Cambio caller’s cards are protected.')
  return filledSlot(ctx, ref)
}

function twoPlayerTargets(ctx: Context, first: CardRef, second: CardRef): [Slot, Slot] | GameError {
  if (first.playerId === second.playerId) return fail('INVALID_TARGET', 'Choose cards belonging to two different players.')
  const a = powerTarget(ctx, first)
  if (isError(a)) return a
  const b = powerTarget(ctx, second)
  if (isError(b)) return b
  return [a, b]
}

function swapCards(a: Slot, b: Slot): void {
  ;[a.card, b.card] = [b.card, a.card]
}

// ---------------------------------------------------------------------------
// Drawing and replacing

function drawDeck(ctx: Context, actorId: PlayerId): Failure {
  const error = requireTurnStart(ctx, actorId)
  if (error) return error
  if (!canDraw(ctx.state)) return fail('NO_CARDS_TO_DRAW', 'There are no cards left to draw.')
  const roundError = ctx.round({ type: 'begin-turn', actorId })
  if (roundError) return roundError
  closeWindow(ctx)
  const card = drawOne(ctx) as Card
  ctx.state.turn.held = { card, source: 'deck' }
  ctx.emit({ type: 'card-drawn', playerId: actorId, source: 'deck' })
  ctx.emit({ type: 'held-card', card }, actorId)
  return null
}

function takeDiscard(ctx: Context, actorId: PlayerId): Failure {
  const error = requireTurnStart(ctx, actorId)
  if (error) return error
  if (ctx.state.discardPile.length === 0) return fail('NO_CARDS_TO_DRAW', 'The discard pile is empty.')
  if (!ctx.state.players[actorId].slots.some((slot) => slot.card)) {
    return fail('INVALID_STAGE', 'You need a card on your board to replace with the discard.')
  }
  const roundError = ctx.round({ type: 'begin-turn', actorId })
  if (roundError) return roundError
  closeWindow(ctx)
  const card = ctx.state.discardPile.pop() as Card
  ctx.state.turn.held = { card, source: 'discard' }
  ctx.emit({ type: 'card-drawn', playerId: actorId, source: 'discard', card })
  return null
}

function swapHeld(ctx: Context, actorId: PlayerId, slotId: string): Failure {
  const error = requireHeld(ctx, actorId)
  if (error) return error
  const slot = filledSlot(ctx, { playerId: actorId, slotId })
  if (isError(slot)) return slot
  const replaced = slot.card as Card
  slot.card = (ctx.state.turn.held as { card: Card }).card
  ctx.state.discardPile.push(replaced)
  ctx.emit({ type: 'card-swapped', playerId: actorId, slotId, discarded: replaced })
  openWindow(ctx, replaced)
  return endTurn(ctx)
}

function discardHeld(ctx: Context, actorId: PlayerId): Failure {
  const error = requireHeld(ctx, actorId)
  if (error) return error
  const held = ctx.state.turn.held as { card: Card; source: 'deck' | 'discard' }
  if (held.source === 'discard') return fail('MUST_SWAP', 'A card taken from the discard pile must replace one of your cards.')
  const power = powerOf(held.card)
  ctx.state.turn.held = null
  ctx.state.discardPile.push(held.card)
  ctx.emit({ type: 'card-discarded', playerId: actorId, card: held.card, power })
  openWindow(ctx, held.card)
  if (power === 'skip') return endTurn(ctx, true)
  if (!power) return endTurn(ctx)
  ctx.state.turn.power = power === 'black-king' ? { type: 'black-king', selection: null } : { type: power }
  return null
}

function callCambio(ctx: Context, actorId: PlayerId): Failure {
  const error = requireTurnStart(ctx, actorId)
  if (error) return error
  return ctx.round({ type: 'call-cambio', actorId })
}

// ---------------------------------------------------------------------------
// Powers

function peekOwn(ctx: Context, actorId: PlayerId, slotId: string): Failure {
  const error = requirePower(ctx, actorId, 'own-peek')
  if (error) return error
  const target = { playerId: actorId, slotId }
  const slot = filledSlot(ctx, target)
  if (isError(slot)) return slot
  ctx.emit({ type: 'card-peeked', playerId: actorId, target })
  ctx.emit({ type: 'peek-result', target, card: slot.card as Card }, actorId)
  return endTurn(ctx)
}

function peekOpponent(ctx: Context, actorId: PlayerId, target: CardRef): Failure {
  const error = requirePower(ctx, actorId, 'opponent-peek')
  if (error) return error
  if (target.playerId === actorId) return fail('INVALID_TARGET', 'Choose another player’s card.')
  const slot = powerTarget(ctx, target)
  if (isError(slot)) return slot
  ctx.emit({ type: 'card-peeked', playerId: actorId, target })
  ctx.emit({ type: 'peek-result', target, card: slot.card as Card }, actorId)
  return endTurn(ctx)
}

function queenSwap(ctx: Context, actorId: PlayerId, first: CardRef, second: CardRef): Failure {
  const error = requirePower(ctx, actorId, 'queen')
  if (error) return error
  const slots = twoPlayerTargets(ctx, first, second)
  if (isError(slots)) return slots
  swapCards(slots[0], slots[1])
  ctx.emit({ type: 'queen-swapped', playerId: actorId, first, second })
  return endTurn(ctx)
}

function kingLook(ctx: Context, actorId: PlayerId, first: CardRef, second: CardRef): Failure {
  const error = requirePower(ctx, actorId, 'black-king')
  if (error) return error
  const power = ctx.state.turn.power as Extract<GameState['turn']['power'], { type: 'black-king' }>
  if (power.selection) return fail('INVALID_STAGE', 'Decide whether to swap the cards you already looked at.')
  const slots = twoPlayerTargets(ctx, first, second)
  if (isError(slots)) return slots
  const [a, b] = slots as [Slot, Slot]
  power.selection = [
    { ...first, cardId: (a.card as Card).id },
    { ...second, cardId: (b.card as Card).id },
  ]
  ctx.emit({ type: 'king-selected', playerId: actorId, first, second })
  ctx.emit({ type: 'king-result', cards: [{ ...first, card: a.card as Card }, { ...second, card: b.card as Card }] }, actorId)
  return null
}

function kingDecide(ctx: Context, actorId: PlayerId, swap: boolean): Failure {
  const error = requirePower(ctx, actorId, 'black-king')
  if (error) return error
  const power = ctx.state.turn.power as Extract<GameState['turn']['power'], { type: 'black-king' }>
  if (!power.selection) return fail('INVALID_STAGE', 'Choose two cards to look at first.')
  const [first, second] = power.selection
  if (swap) swapCards(filledSlot(ctx, first) as Slot, filledSlot(ctx, second) as Slot)
  ctx.emit({
    type: 'king-resolved',
    playerId: actorId,
    swapped: swap,
    first: { playerId: first.playerId, slotId: first.slotId },
    second: { playerId: second.playerId, slotId: second.slotId },
  })
  return endTurn(ctx)
}

function skipPower(ctx: Context, actorId: PlayerId): Failure {
  const error = requirePower(ctx, actorId)
  if (error) return error
  ctx.emit({ type: 'power-skipped', playerId: actorId })
  return endTurn(ctx)
}

// ---------------------------------------------------------------------------
// Matching

function match(ctx: Context, actorId: PlayerId, windowId: number, target: CardRef): Failure {
  const { state } = ctx
  const phase = gamePhase(state)
  if (phase === 'ended') return fail('GAME_OVER', 'This game has already been scored.')
  const actor = seated(ctx, actorId)
  if (!actor) return fail('NOT_A_PLAYER', 'You are not in this game.')
  const window = state.matchingWindow
  if (!window || window.id !== windowId) return fail('MATCH_WINDOW_CLOSED', 'That matching window is no longer open.')
  if (isProtected(state, actorId)) return fail('CALLER_FROZEN', 'The Cambio caller cannot match after calling.')
  if (actor.done) return fail('ALREADY_DONE', 'You already tapped Done.')
  if (owesGive(ctx, actorId)) return fail('MUST_GIVE_CARD', 'Give a card to the player you matched before matching again.')
  if (isProtected(state, target.playerId)) return fail('TARGET_PROTECTED', 'The Cambio caller’s cards are protected.')
  const slot = filledSlot(ctx, target)
  if (isError(slot)) return slot

  const card = slot.card as Card
  const correct = card.value === window.rank
  ctx.emit({ type: 'match-attempted', playerId: actorId, target, card, correct })

  if (correct) {
    slot.card = null
    state.discardPile.push(card)
    if (target.playerId !== actorId && cardCount(state, actorId) > 0) {
      state.pendingGives.push({ giverId: actorId, recipientId: target.playerId })
      ctx.emit({ type: 'give-required', giverId: actorId, recipientId: target.playerId })
    }
    return null
  }

  const penalty = drawOne(ctx)
  if (penalty) {
    actor.pendingCards.push(penalty)
    ctx.emit({ type: 'penalty-dealt', playerId: actorId })
  }
  return null
}

function giveCard(ctx: Context, actorId: PlayerId, slotId: string): Failure {
  const giveIndex = ctx.state.pendingGives.findIndex((give) => give.giverId === actorId)
  if (giveIndex < 0) return fail('INVALID_STAGE', 'You do not owe anyone a card.')
  const slot = filledSlot(ctx, { playerId: actorId, slotId })
  if (isError(slot)) return slot
  const [give] = ctx.state.pendingGives.splice(giveIndex, 1)
  ctx.state.players[give.recipientId].pendingCards.push(slot.card as Card)
  slot.card = null
  ctx.emit({ type: 'card-given', giverId: actorId, slotId, recipientId: give.recipientId })
  return null
}

function placeCard(ctx: Context, actorId: PlayerId, placement: { slotId: string } | { newInRow: 0 | 1 }): Failure {
  const player = seated(ctx, actorId)
  if (!player) return fail('NOT_A_PLAYER', 'You are not in this game.')
  if (player.pendingCards.length === 0) return fail('INVALID_STAGE', 'You have no cards to place.')

  let slot: Slot
  let newPosition = false
  if ('slotId' in placement) {
    const existing = findSlot(player, placement.slotId)
    if (!existing || existing.card) return fail('INVALID_TARGET', 'Choose an empty position or a new position at the end of a row.')
    slot = existing
  } else {
    if (placement.newInRow !== 0 && placement.newInRow !== 1) return fail('INVALID_TARGET', 'Rows are 0 (top) and 1 (bottom).')
    const rowColumns = player.slots.filter((candidate) => candidate.row === placement.newInRow).map((candidate) => candidate.column)
    slot = { id: `s${player.nextSlotNumber}`, row: placement.newInRow, column: rowColumns.length ? Math.max(...rowColumns) + 1 : 0, card: null }
    player.nextSlotNumber += 1
    player.slots.push(slot)
    newPosition = true
  }
  slot.card = player.pendingCards.shift() as Card
  ctx.emit({ type: 'card-placed', playerId: actorId, slotId: slot.id, row: slot.row, column: slot.column, newPosition })
  return null
}

// ---------------------------------------------------------------------------
// End of round

function markDone(ctx: Context, actorId: PlayerId): Failure {
  if (gamePhase(ctx.state) !== 'done-window') return fail('INVALID_PHASE', 'Done is only available after the final turn.')
  const player = seated(ctx, actorId)
  if (!player) return fail('NOT_A_PLAYER', 'You are not in this game.')
  if (player.done || ctx.state.round.callerId === actorId) return fail('ALREADY_DONE', 'You are already done.')
  if (owesGive(ctx, actorId)) return fail('MUST_GIVE_CARD', 'Give a card to the player you matched first.')
  player.done = true
  ctx.emit({ type: 'player-done', playerId: actorId })
  return null
}

function finalizeIfDone(ctx: Context): void {
  const { state } = ctx
  if (gamePhase(state) !== 'done-window') return
  const callerId = state.round.callerId as PlayerId
  const waiting = state.seatOrder.filter((id) => id !== callerId && !state.players[id].done)
  if (waiting.length > 0) return

  closeWindow(ctx)
  const hands = Object.fromEntries(state.seatOrder.map((id) => {
    const player = state.players[id]
    return [id, [...player.slots.flatMap((slot) => (slot.card ? [slot.card] : [])), ...player.pendingCards]]
  })) as Record<PlayerId, Card[]>
  const score = scoreRound(callerId, state.seatOrder.map((id) => ({ playerId: id, cards: hands[id] })))
  state.result = { score, hands, removedPlayerIds: [...state.removedPlayerIds], removedHands: structuredClone(state.removedHands) }
  ctx.emit({ type: 'round-scored', result: state.result })
}

// ---------------------------------------------------------------------------
// Host decisions for disconnected players

function forfeitTurn(ctx: Context, playerId: PlayerId): Failure {
  const error = requireCurrent(ctx, playerId)
  if (error) return error
  if (ctx.state.round.turnStage === 'start') {
    const roundError = ctx.round({ type: 'begin-turn', actorId: playerId })
    if (roundError) return roundError
  }
  const held = ctx.state.turn.held
  if (held) {
    ctx.state.discardPile.push(held.card)
    // A card drawn from the deck lands face-up, so it can be matched. A card
    // taken from the discard pile simply goes back.
    if (held.source === 'deck') {
      ctx.emit({ type: 'card-discarded', playerId, card: held.card, power: null })
      openWindow(ctx, held.card)
    }
  }
  ctx.emit({ type: 'turn-forfeited', playerId })
  return endTurn(ctx)
}

function resolvePending(ctx: Context, playerId: PlayerId): Failure {
  const player = seated(ctx, playerId)
  if (!player) return fail('NOT_A_PLAYER', 'That player is not in this game.')
  if (gamePhase(ctx.state) === 'ended') return fail('GAME_OVER', 'This game has already been scored.')
  if (player.pendingCards.length === 0 && !owesGive(ctx, playerId)) {
    return fail('NOTHING_PENDING', 'That player has no cards to place or give.')
  }
  ctx.emit({ type: 'pending-resolved-by-host', playerId })

  // Place first: a giver whose board is empty may only have unplaced cards to give.
  while (player.pendingCards.length > 0) {
    const empty = player.slots.find((slot) => !slot.card)
    const shorterRow = player.slots.filter((slot) => slot.row === 0).length <= player.slots.filter((slot) => slot.row === 1).length ? 0 : 1
    const error = placeCard(ctx, playerId, empty ? { slotId: empty.id } : { newInRow: shorterRow })
    if (error) return error
  }
  while (owesGive(ctx, playerId)) {
    const filled = player.slots.filter((slot) => slot.card)
    if (filled.length === 0) break
    const error = giveCard(ctx, playerId, filled[Math.floor(ctx.rng() * filled.length)].id)
    if (error) return error
  }
  return null
}

function removePlayer(ctx: Context, playerId: PlayerId): Failure {
  const { state } = ctx
  const player = seated(ctx, playerId)
  if (!player) return fail('NOT_A_PLAYER', 'That player is not in this game.')
  if (isProtected(state, playerId)) return fail('TARGET_PROTECTED', 'The Cambio caller cannot be removed after calling.')
  if (state.seatOrder.length <= 2) return fail('TOO_FEW_PLAYERS', 'At least two players must remain in the game.')

  const wasCurrent = state.round.currentPlayerId === playerId
  if (gamePhase(state) !== 'done-window') {
    const roundError = ctx.round({ type: 'remove-player', playerId })
    if (roundError) return roundError
  }

  const returned: Card[] = [...player.slots.flatMap((slot) => (slot.card ? [slot.card] : [])), ...player.pendingCards]
  state.removedHands[playerId] = [...returned]
  if (wasCurrent && state.turn.held) {
    if (state.turn.held.source === 'discard') state.discardPile.push(state.turn.held.card)
    else returned.push(state.turn.held.card)
  }
  if (wasCurrent) state.turn = { held: null, power: null }
  // Unseen at the bottom; shuffled so their old positions reveal nothing.
  state.drawPile.push(...shuffle(returned, ctx.rng))

  state.pendingGives = state.pendingGives.filter((give) => {
    const involved = give.giverId === playerId || give.recipientId === playerId
    if (involved) ctx.emit({ type: 'give-cancelled', giverId: give.giverId, recipientId: give.recipientId })
    return !involved
  })
  state.seatOrder = state.seatOrder.filter((id) => id !== playerId)
  delete state.players[playerId]
  state.removedPlayerIds.push(playerId)
  ctx.emit({ type: 'player-removed', playerId })
  return null
}

// ---------------------------------------------------------------------------
// Invariants re-established after every accepted command

function normalize(ctx: Context): void {
  const { state } = ctx

  // A giver with no cards left has nothing to give.
  state.pendingGives = state.pendingGives.filter((give) => {
    const giver = state.players[give.giverId]
    const hasCard = giver.slots.some((slot) => slot.card) || giver.pendingCards.length > 0
    if (!hasCard) ctx.emit({ type: 'give-cancelled', giverId: give.giverId, recipientId: give.recipientId })
    return hasCard
  })

  // A black-King selection is void if a match or give moved either card.
  const power = state.turn.power
  if (power?.type === 'black-king' && power.selection) {
    const stillValid = power.selection.every((ref) => {
      const player = state.players[ref.playerId]
      return player && findSlot(player, ref.slotId)?.card?.id === ref.cardId
    })
    if (!stillValid) {
      power.selection = null
      ctx.emit({ type: 'power-selection-reset', playerId: state.round.currentPlayerId as PlayerId })
    }
  }

  // Keep turn order's card counts current; a player at zero auto-calls Cambio.
  const roundOver = (): boolean => state.round.phase === 'ended'
  if (!roundOver()) {
    for (const id of state.seatOrder) {
      if (roundOver()) break
      if (isProtected(state, id)) continue
      const count = cardCount(state, id)
      const tracked = state.round.players.find((player) => player.id === id)
      if (tracked && tracked.cardCount !== count) ctx.round({ type: 'set-card-count', playerId: id, cardCount: count })
    }
  }

  finalizeIfDone(ctx)
}
