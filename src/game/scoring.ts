/**
 * Pure scoring and series rules shared by the browser and authoritative server.
 * This module deliberately has no React, persistence, clock, or network dependencies.
 */

export type CardValue = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K'
export type CardSuit = '♠' | '♥' | '♦' | '♣'

export interface ScoringCard {
  value: CardValue
  suit: CardSuit
}

export interface PlayerHand {
  playerId: string
  /** Empty fixed positions are represented by null and contribute no points. */
  cards: readonly (ScoringCard | null)[]
}

export interface PlayerScore {
  playerId: string
  score: number
}

export type CallerOutcome = 'won' | 'lost-to-tie' | 'lost-to-lower-score'
export type RoundResolution = 'resolved'

export interface RoundScoreResult {
  callerId: string
  standings: readonly PlayerScore[]
  lowestScore: number
  lowestPlayerIds: readonly string[]
  /** Game wins awarded by the currently confirmed rules. */
  winnerIds: readonly string[]
  callerOutcome: CallerOutcome
  resolution: RoundResolution
  /** Reserved for future rule variants; empty under the current house rules. */
  unresolvedTiePlayerIds: readonly string[]
}

const NUMBER_VALUES: Readonly<Record<Exclude<CardValue, 'A' | 'J' | 'Q' | 'K'>, number>> = {
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
}

export function scoreCard(card: ScoringCard): number {
  if (card.value === 'A') return 1
  if (card.value === 'J') return 11
  if (card.value === 'Q') return 12
  if (card.value === 'K') return card.suit === '♥' || card.suit === '♦' ? -1 : 13
  return NUMBER_VALUES[card.value]
}

export function scoreHand(cards: readonly (ScoringCard | null)[]): number {
  return cards.reduce<number>((total, card) => total + (card ? scoreCard(card) : 0), 0)
}

/**
 * Scores a finished game and applies the caller-specific tie rule.
 *
 * The house rules define a tie involving the caller: every tied non-caller wins.
 * If the caller is not among the lowest players, every player tied for the actual
 * lowest score receives a game win.
 */
export function scoreRound(callerId: string, hands: readonly PlayerHand[]): RoundScoreResult {
  if (hands.length < 2) throw new Error('A round requires at least two players')

  const playerIds = hands.map((hand) => hand.playerId)
  if (new Set(playerIds).size !== playerIds.length) throw new Error('Player IDs must be unique')
  if (!playerIds.includes(callerId)) throw new Error('The Cambio caller must be a round participant')

  const standings = hands.map((hand) => ({ playerId: hand.playerId, score: scoreHand(hand.cards) }))
  const lowestScore = Math.min(...standings.map((standing) => standing.score))
  const lowestPlayerIds = standings.filter((standing) => standing.score === lowestScore).map((standing) => standing.playerId)
  const callerIsLowest = lowestPlayerIds.includes(callerId)

  if (callerIsLowest && lowestPlayerIds.length === 1) {
    return {
      callerId,
      standings,
      lowestScore,
      lowestPlayerIds,
      winnerIds: [callerId],
      callerOutcome: 'won',
      resolution: 'resolved',
      unresolvedTiePlayerIds: [],
    }
  }

  if (callerIsLowest) {
    return {
      callerId,
      standings,
      lowestScore,
      lowestPlayerIds,
      winnerIds: lowestPlayerIds.filter((playerId) => playerId !== callerId),
      callerOutcome: 'lost-to-tie',
      resolution: 'resolved',
      unresolvedTiePlayerIds: [],
    }
  }

  return {
    callerId,
    standings,
    lowestScore,
    lowestPlayerIds,
    winnerIds: lowestPlayerIds,
    callerOutcome: 'lost-to-lower-score',
    resolution: 'resolved',
    unresolvedTiePlayerIds: [],
  }
}
export interface WinLossLine {
  wins: number
  losses: number
  draws: number
}

export interface HeadToHeadRecord {
  /** Sorted so the same pair always has the same durable key. */
  playerIds: readonly [string, string]
  games: Readonly<Record<string, WinLossLine>>
  matches: Readonly<Record<string, WinLossLine>>
}

export type RecordLevel = 'game' | 'match'

export function headToHeadKey(firstPlayerId: string, secondPlayerId: string): string {
  if (!firstPlayerId || !secondPlayerId) throw new Error('Player IDs cannot be empty')
  if (firstPlayerId === secondPlayerId) throw new Error('A player cannot have a head-to-head record against themself')
  return [firstPlayerId, secondPlayerId].sort().join('::')
}

export function createHeadToHeadRecord(firstPlayerId: string, secondPlayerId: string): HeadToHeadRecord {
  const playerIds = [firstPlayerId, secondPlayerId].sort() as [string, string]
  if (playerIds[0] === playerIds[1]) throw new Error('A player cannot have a head-to-head record against themself')
  const emptyLine = (): WinLossLine => ({ wins: 0, losses: 0, draws: 0 })
  return {
    playerIds,
    games: { [playerIds[0]]: emptyLine(), [playerIds[1]]: emptyLine() },
    matches: { [playerIds[0]]: emptyLine(), [playerIds[1]]: emptyLine() },
  }
}

/** Records one game or completed match for a particular pair of participants. */
export function recordHeadToHeadOutcome(
  record: HeadToHeadRecord,
  level: RecordLevel,
  winnerIds: readonly string[],
): HeadToHeadRecord {
  const [first, second] = record.playerIds
  const winnerSet = new Set(winnerIds)
  for (const winnerId of winnerSet) {
    if (!record.playerIds.includes(winnerId)) throw new Error(`Winner ${winnerId} is not in this head-to-head record`)
  }

  const firstWon = winnerSet.has(first)
  const secondWon = winnerSet.has(second)
  const recordField = level === 'game' ? 'games' : 'matches'
  const current = record[recordField]
  let firstLine: WinLossLine
  let secondLine: WinLossLine

  if (firstWon !== secondWon) {
    firstLine = {
      ...current[first],
      wins: current[first].wins + (firstWon ? 1 : 0),
      losses: current[first].losses + (secondWon ? 1 : 0),
    }
    secondLine = {
      ...current[second],
      wins: current[second].wins + (secondWon ? 1 : 0),
      losses: current[second].losses + (firstWon ? 1 : 0),
    }
  } else {
    firstLine = { ...current[first], draws: current[first].draws + 1 }
    secondLine = { ...current[second], draws: current[second].draws + 1 }
  }

  return { ...record, [recordField]: { ...current, [first]: firstLine, [second]: secondLine } }
}

/**
 * Applies a multiplayer result to every pair. Co-winners draw against each other,
 * and each winner records a win against every non-winner.
 */
export function recordOutcomeAcrossPairs(
  records: Readonly<Record<string, HeadToHeadRecord>>,
  level: RecordLevel,
  participantIds: readonly string[],
  winnerIds: readonly string[],
): Readonly<Record<string, HeadToHeadRecord>> {
  if (new Set(participantIds).size !== participantIds.length) throw new Error('Participant IDs must be unique')
  const participantSet = new Set(participantIds)
  if (winnerIds.some((winnerId) => !participantSet.has(winnerId))) throw new Error('Every winner must be a participant')

  const next = { ...records }
  for (let firstIndex = 0; firstIndex < participantIds.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < participantIds.length; secondIndex += 1) {
      const first = participantIds[firstIndex]
      const second = participantIds[secondIndex]
      const key = headToHeadKey(first, second)
      const record = next[key] ?? createHeadToHeadRecord(first, second)
      next[key] = recordHeadToHeadOutcome(record, level, winnerIds.filter((winnerId) => winnerId === first || winnerId === second))
    }
  }
  return next
}

export type SeriesStatus = 'active' | 'extension-pending' | 'complete'

export interface ExtensionOffer {
  proposedBestOf: number
  votes: Readonly<Partial<Record<string, boolean>>>
}

export interface SeriesState {
  playerIds: readonly [string, string]
  bestOf: number
  targetWins: number
  gameWins: Readonly<Record<string, number>>
  gamesPlayed: number
  status: SeriesStatus
  /** The player who hit the target; final only when status is complete. */
  leaderId: string | null
  extensionOffer: ExtensionOffer | null
}

export function winsNeeded(bestOf: number): number {
  if (!Number.isInteger(bestOf) || bestOf < 1) throw new Error('Best-of must be a positive integer')
  return Math.ceil(bestOf / 2)
}

export function createSeries(firstPlayerId: string, secondPlayerId: string, bestOf: number): SeriesState {
  if (!firstPlayerId || !secondPlayerId) throw new Error('Player IDs cannot be empty')
  if (firstPlayerId === secondPlayerId) throw new Error('A series requires two different players')
  const targetWins = winsNeeded(bestOf)
  return {
    playerIds: [firstPlayerId, secondPlayerId],
    bestOf,
    targetWins,
    gameWins: { [firstPlayerId]: 0, [secondPlayerId]: 0 },
    gamesPlayed: 0,
    status: 'active',
    leaderId: null,
    extensionOffer: null,
  }
}

/** Records a game. Pass null when the game produced no single series winner. */
export function recordSeriesGame(state: SeriesState, winnerId: string | null): SeriesState {
  if (state.status !== 'active') throw new Error('A game can only be recorded while the series is active')
  if (winnerId !== null && !state.playerIds.includes(winnerId)) throw new Error('The game winner must be a series player')

  const gameWins = { ...state.gameWins }
  if (winnerId) gameWins[winnerId] += 1
  const reachedTarget = winnerId !== null && gameWins[winnerId] >= state.targetWins

  return {
    ...state,
    gameWins,
    gamesPlayed: state.gamesPlayed + 1,
    status: reachedTarget ? 'extension-pending' : 'active',
    leaderId: reachedTarget ? winnerId : null,
    extensionOffer: null,
  }
}

/** Allows the host to adjust the series length between games. */
export function changeSeriesBestOf(state: SeriesState, bestOf: number): SeriesState {
  if (state.status === 'complete') throw new Error('A completed series cannot be changed')
  const targetWins = winsNeeded(bestOf)
  const playersAtTarget = state.playerIds.filter((playerId) => state.gameWins[playerId] >= targetWins)
  if (playersAtTarget.length > 1) {
    throw new Error('That best-of value would make both players winners; choose a larger series')
  }
  return {
    ...state,
    bestOf,
    targetWins,
    status: playersAtTarget.length === 1 ? 'extension-pending' : 'active',
    leaderId: playersAtTarget[0] ?? null,
    extensionOffer: null,
  }
}

/** Creates the proposal shown after a player reaches the current target. */
export function offerSeriesExtension(state: SeriesState, proposedBestOf = state.bestOf + 2): SeriesState {
  if (state.status !== 'extension-pending' || !state.leaderId) {
    throw new Error('An extension can only be offered after a player reaches the target')
  }
  const proposedTarget = winsNeeded(proposedBestOf)
  if (proposedTarget <= state.gameWins[state.leaderId]) {
    throw new Error('The extension must raise the target beyond the leader’s current wins')
  }
  return { ...state, extensionOffer: { proposedBestOf, votes: {} } }
}

/**
 * Records one player's extension decision. Either rejection finishes the match;
 * unanimous acceptance applies the proposal and resumes the series.
 */
export function voteOnSeriesExtension(state: SeriesState, playerId: string, accept: boolean): SeriesState {
  if (state.status !== 'extension-pending' || !state.leaderId || !state.extensionOffer) {
    throw new Error('There is no extension offer to vote on')
  }
  if (!state.playerIds.includes(playerId)) throw new Error('Only series players may vote on an extension')

  const votes = { ...state.extensionOffer.votes, [playerId]: accept }
  if (!accept) return { ...state, status: 'complete', extensionOffer: { ...state.extensionOffer, votes } }

  const unanimous = state.playerIds.every((participantId) => votes[participantId] === true)
  if (!unanimous) return { ...state, extensionOffer: { ...state.extensionOffer, votes } }

  const bestOf = state.extensionOffer.proposedBestOf
  return {
    ...state,
    bestOf,
    targetWins: winsNeeded(bestOf),
    status: 'active',
    leaderId: null,
    extensionOffer: null,
  }
}
