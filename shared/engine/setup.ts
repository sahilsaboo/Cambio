/**
 * Game setup: config validation, choosing the first player, and dealing.
 */

import { buildDecks, DECK_SIZE, highCardRank, shuffle, type Card, type Rng } from './cards'
import { createRoundState, type PlayerId } from './round'
import {
  MAX_DECKS,
  MAX_HAND_SIZE,
  MAX_PLAYERS,
  MIN_DRAW_PILE_AFTER_DEAL,
  MIN_HAND_SIZE,
  MIN_PLAYERS,
  type GameConfig,
  type GameEvent,
  type GameState,
  type PlayerState,
  type Slot,
} from './types'

/** Returns a reason the configuration is invalid, or null when a game can start. */
export function validateGameConfig(playerCount: number, config: GameConfig): string | null {
  if (!Number.isInteger(playerCount) || playerCount < MIN_PLAYERS || playerCount > MAX_PLAYERS) {
    return `A game needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players.`
  }
  const { handSize, deckCount } = config
  if (!Number.isInteger(handSize) || handSize < MIN_HAND_SIZE || handSize > MAX_HAND_SIZE || handSize % 2 !== 0) {
    return `Hand size must be an even number from ${MIN_HAND_SIZE} to ${MAX_HAND_SIZE}.`
  }
  if (!Number.isInteger(deckCount) || deckCount < 1 || deckCount > MAX_DECKS) {
    return `Deck count must be from 1 to ${MAX_DECKS}.`
  }
  const remaining = drawPileAfterDeal(playerCount, config)
  if (remaining < MIN_DRAW_PILE_AFTER_DEAL) {
    return `Only ${Math.max(remaining, 0)} cards would be left to draw (minimum ${MIN_DRAW_PILE_AFTER_DEAL}). Add a deck or lower the hand size.`
  }
  return null
}

/** Cards left in the draw pile after dealing every hand and flipping the first discard. */
export function drawPileAfterDeal(playerCount: number, config: GameConfig): number {
  return config.deckCount * DECK_SIZE - playerCount * config.handSize - 1
}

/** Smallest deck count that lets this player count and hand size start, or null if none can. */
export function minimumDeckCount(playerCount: number, handSize: number): number | null {
  for (let deckCount = 1; deckCount <= MAX_DECKS; deckCount += 1) {
    if (drawPileAfterDeal(playerCount, { handSize, deckCount }) >= MIN_DRAW_PILE_AFTER_DEAL) return deckCount
  }
  return null
}

export interface HighCardDraw {
  /** One entry per draw round. Later rounds contain only the players who tied for highest. */
  rounds: Array<Array<{ playerId: PlayerId; card: Card }>>
  winnerId: PlayerId
}

/**
 * Game 1 of a room: everyone draws from a shuffled deck, Ace high, suits
 * ignored. Players tied for highest keep drawing until one wins.
 */
export function highCardDraw(playerIds: readonly PlayerId[], rng: Rng): HighCardDraw {
  if (playerIds.length < 1) throw new Error('High-card draw needs at least one player.')
  // Separate IDs so these public cards can never be confused with the game deck.
  const freshDeck = () => shuffle(buildDecks(1).map((card) => ({ ...card, id: `high-${card.id}` })), rng)
  let deck = freshDeck()
  let contenders = [...playerIds]
  const rounds: HighCardDraw['rounds'] = []
  while (true) {
    const draws = contenders.map((playerId) => {
      if (deck.length === 0) deck = freshDeck()
      return { playerId, card: deck.shift() as Card }
    })
    rounds.push(draws)
    const best = Math.max(...draws.map((draw) => highCardRank(draw.card)))
    contenders = draws.filter((draw) => highCardRank(draw.card) === best).map((draw) => draw.playerId)
    if (contenders.length === 1) return { rounds, winnerId: contenders[0] }
  }
}

export type StartingPlayerChoice =
  | { playerId: PlayerId; method: 'previous-winner' }
  | { playerId: PlayerId; method: 'high-card'; highCard: HighCardDraw }

/**
 * Later games start with the previous winner (random among tied winners).
 * Falls back to a high-card draw for game 1 or when no previous winner is still seated.
 */
export function chooseStartingPlayer(
  playerIds: readonly PlayerId[],
  previousWinnerIds: readonly PlayerId[] | null,
  rng: Rng,
): StartingPlayerChoice {
  const seatedWinners = (previousWinnerIds ?? []).filter((id) => playerIds.includes(id))
  if (seatedWinners.length > 0) {
    return { playerId: seatedWinners[Math.floor(rng() * seatedWinners.length)], method: 'previous-winner' }
  }
  const highCard = highCardDraw(playerIds, rng)
  return { playerId: highCard.winnerId, method: 'high-card', highCard }
}

export interface CreateGameInput {
  gameId: string
  /** Seated players in clockwise order. */
  playerIds: readonly PlayerId[]
  startingPlayerId: PlayerId
  config: GameConfig
}

/** Shuffles, deals two-row hands, and flips a random starting discard (not matchable). */
export function createGame(input: CreateGameInput, rng: Rng): { state: GameState; events: GameEvent[] } {
  const { gameId, playerIds, startingPlayerId, config } = input
  if (new Set(playerIds).size !== playerIds.length) throw new Error('Player IDs must be unique.')
  const invalid = validateGameConfig(playerIds.length, config)
  if (invalid) throw new Error(invalid)
  if (!playerIds.includes(startingPlayerId)) throw new Error('The starting player must be seated.')

  const deck = shuffle(buildDecks(config.deckCount), rng)
  const columns = config.handSize / 2
  const players: Record<PlayerId, PlayerState> = {}
  for (const id of playerIds) {
    const slots: Slot[] = Array.from({ length: config.handSize }, (_, index) => ({
      id: `s${index}`,
      row: index < columns ? 0 : 1,
      column: index % columns,
      card: null,
    }))
    players[id] = { id, slots, nextSlotNumber: config.handSize, pendingCards: [], done: false }
  }
  // Deal one card at a time around the table, like a real dealer.
  for (let index = 0; index < config.handSize; index += 1) {
    for (const id of playerIds) players[id].slots[index].card = deck.shift() as Card
  }
  const startingDiscard = deck.shift() as Card

  const state: GameState = {
    schemaVersion: 1,
    gameId,
    config: { ...config },
    seatOrder: [...playerIds],
    players,
    drawPile: deck,
    discardPile: [startingDiscard],
    round: createRoundState({
      roundId: gameId,
      playerIds,
      startingPlayerId,
      initialCardCounts: Object.fromEntries(playerIds.map((id) => [id, config.handSize])),
    }),
    turn: { held: null, power: null },
    matchingWindow: null,
    nextWindowId: 1,
    pendingGives: [],
    removedPlayerIds: [],
    removedHands: {},
    result: null,
    revision: 0,
  }

  return {
    state,
    events: [
      {
        audience: 'all',
        type: 'game-started',
        seatOrder: [...playerIds],
        startingPlayerId,
        handSize: config.handSize,
        deckCount: config.deckCount,
        startingDiscard,
      },
      { audience: 'all', type: 'turn-started', playerId: startingPlayerId, turnNumber: 1 },
    ],
  }
}
