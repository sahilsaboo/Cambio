/**
 * Best-of-X series shared by every player in a room.
 *
 * - The first player to ceil(X / 2) game wins reaches the target. Every winner
 *   of a game (ties included) gets a game win.
 * - If several players reach the target together, the series goes to a
 *   tiebreak among them: it continues until exactly one of them wins a game.
 * - Reaching the target opens an extension decision: the host proposes a new
 *   best-of (or ends the series), then every current player votes (the room
 *   casts the host's yes along with the proposal). Any "no" ends the series;
 *   unanimous "yes" continues with the new length.
 * - Players joining between games enter with 0 wins; players who leave are
 *   dropped from the series and its votes.
 *
 * Pure functions: each returns a new state or throws a SeriesError.
 */

import type { PlayerId } from './round'

export const MIN_BEST_OF = 1
export const MAX_BEST_OF = 15
export const DEFAULT_BEST_OF = 3

export type SeriesStatus = 'active' | 'tiebreak' | 'extension-pending' | 'complete'

export interface SeriesExtension {
  /** Shared with best-of changes so every format change has a unique, ordered number. */
  sequence: number
  /** Null until the host proposes a length. */
  proposedBestOf: number | null
  votes: Record<PlayerId, boolean>
}

export interface SeriesState {
  number: number
  bestOf: number
  targetWins: number
  /** Current participants in join order. */
  playerIds: PlayerId[]
  /** Players who left; their wins stay on record. */
  formerPlayerIds: PlayerId[]
  wins: Record<PlayerId, number>
  gamesPlayed: number
  status: SeriesStatus
  /** Tiebreak: the tied players. Extension or complete: the single leader. */
  leaderIds: PlayerId[]
  extension: SeriesExtension | null
  winnerId: PlayerId | null
  /** Last used format-change sequence (best-of changes and extension offers). */
  changeSequence: number
}

export class SeriesError extends Error {
  constructor(public code: 'INVALID_BEST_OF' | 'INVALID_PHASE' | 'NOT_A_PARTICIPANT' | 'ALREADY_VOTED', message: string) {
    super(message)
  }
}

export function winsNeeded(bestOf: number): number {
  return Math.ceil(bestOf / 2)
}

export function validateBestOf(bestOf: number): string | null {
  if (!Number.isInteger(bestOf) || bestOf < MIN_BEST_OF || bestOf > MAX_BEST_OF || bestOf % 2 === 0) {
    return `Best-of must be an odd number from ${MIN_BEST_OF} to ${MAX_BEST_OF}.`
  }
  return null
}

function requireBestOf(bestOf: number): void {
  const invalid = validateBestOf(bestOf)
  if (invalid) throw new SeriesError('INVALID_BEST_OF', invalid)
}

export function createSeries(number: number, playerIds: readonly PlayerId[], bestOf: number): SeriesState {
  requireBestOf(bestOf)
  return {
    number,
    bestOf,
    targetWins: winsNeeded(bestOf),
    playerIds: [...playerIds],
    formerPlayerIds: [],
    wins: Object.fromEntries(playerIds.map((id) => [id, 0])),
    gamesPlayed: 0,
    status: 'active',
    leaderIds: [],
    extension: null,
    winnerId: null,
    changeSequence: 0,
  }
}

/** Whether a new game may start in this series (a finished series is replaced by a new one). */
export function canPlayGame(series: SeriesState): boolean {
  return series.status === 'active' || series.status === 'tiebreak'
}

/** Re-derives status from current wins after a change in target or players. */
function settle(series: SeriesState): SeriesState {
  if (series.status === 'complete') return series
  const atTarget = series.playerIds.filter((id) => series.wins[id] >= series.targetWins)
  if (atTarget.length === 0) return { ...series, status: 'active', leaderIds: [], extension: null }
  if (atTarget.length > 1) return { ...series, status: 'tiebreak', leaderIds: atTarget, extension: null }
  return openExtension(series, atTarget[0])
}

function openExtension(series: SeriesState, leaderId: PlayerId): SeriesState {
  if (series.status === 'extension-pending' && series.leaderIds[0] === leaderId && series.extension) return series
  const sequence = series.changeSequence + 1
  return {
    ...series,
    status: 'extension-pending',
    leaderIds: [leaderId],
    changeSequence: sequence,
    extension: { sequence, proposedBestOf: null, votes: {} },
  }
}

/** Records a finished game. Every winner gets a game win. */
export function recordSeriesGame(series: SeriesState, winnerIds: readonly PlayerId[]): SeriesState {
  if (!canPlayGame(series)) throw new SeriesError('INVALID_PHASE', 'Resolve the series before recording another game.')
  const wins = { ...series.wins }
  for (const id of winnerIds) if (id in wins) wins[id] += 1
  const next: SeriesState = { ...series, wins, gamesPlayed: series.gamesPlayed + 1 }

  if (series.status === 'tiebreak') {
    const leadersWhoWon = series.leaderIds.filter((id) => winnerIds.includes(id) && next.playerIds.includes(id))
    if (leadersWhoWon.length === 1) return openExtension(next, leadersWhoWon[0])
    // Leaders who won stay in the tiebreak; if none of them won, all stay.
    return { ...next, leaderIds: leadersWhoWon.length > 1 ? leadersWhoWon : series.leaderIds }
  }
  return settle(next)
}

/** Host changes the length between games. May immediately open a tiebreak or extension. */
export function changeBestOf(series: SeriesState, bestOf: number): SeriesState {
  requireBestOf(bestOf)
  if (!canPlayGame(series)) throw new SeriesError('INVALID_PHASE', 'The length can only change while the series is in play.')
  if (bestOf === series.bestOf) return series
  return settle({ ...series, bestOf, targetWins: winsNeeded(bestOf), changeSequence: series.changeSequence + 1, status: 'active', leaderIds: [] })
}

/** Host proposes a longer series after someone reaches the target. */
export function proposeExtension(series: SeriesState, bestOf: number): SeriesState {
  requireBestOf(bestOf)
  if (series.status !== 'extension-pending' || !series.extension) throw new SeriesError('INVALID_PHASE', 'There is no extension to propose.')
  if (series.extension.proposedBestOf !== null) throw new SeriesError('INVALID_PHASE', 'An extension has already been proposed.')
  const leaderWins = series.wins[series.leaderIds[0]]
  if (winsNeeded(bestOf) <= leaderWins) {
    throw new SeriesError('INVALID_BEST_OF', `The new length must need more than ${leaderWins} wins.`)
  }
  return { ...series, extension: { ...series.extension, proposedBestOf: bestOf } }
}

/** One player's vote. Any "no" ends the series; unanimous "yes" extends it. */
export function voteOnExtension(series: SeriesState, playerId: PlayerId, accept: boolean): SeriesState {
  const extension = series.extension
  if (series.status !== 'extension-pending' || !extension || extension.proposedBestOf === null) {
    throw new SeriesError('INVALID_PHASE', 'There is no extension to vote on.')
  }
  if (!series.playerIds.includes(playerId)) throw new SeriesError('NOT_A_PARTICIPANT', 'Only series players may vote.')
  if (playerId in extension.votes) throw new SeriesError('ALREADY_VOTED', 'You already voted.')
  const votes = { ...extension.votes, [playerId]: accept }
  if (!accept) return complete({ ...series, extension: { ...extension, votes } })
  return resolveIfUnanimous({ ...series, extension: { ...extension, votes } })
}

function resolveIfUnanimous(series: SeriesState): SeriesState {
  const extension = series.extension!
  if (!series.playerIds.every((id) => extension.votes[id] === true)) return series
  const bestOf = extension.proposedBestOf!
  return { ...series, bestOf, targetWins: winsNeeded(bestOf), status: 'active', leaderIds: [], extension: null }
}

/** Host ends the series at the target instead of proposing an extension. */
export function endSeries(series: SeriesState): SeriesState {
  if (series.status !== 'extension-pending') throw new SeriesError('INVALID_PHASE', 'The series can only end once someone reaches the target.')
  return complete(series)
}

function complete(series: SeriesState): SeriesState {
  return { ...series, status: 'complete', winnerId: series.leaderIds[0], extension: series.extension }
}

/** Stable seat number for the database: order of first joining the series. */
export function seriesSeat(series: SeriesState, playerId: PlayerId): number {
  return Object.keys(series.wins).indexOf(playerId)
}

export function addSeriesPlayer(series: SeriesState, playerId: PlayerId): SeriesState {
  if (series.playerIds.includes(playerId)) return series
  // Joining between games always starts at 0 wins, including a player who left and came back.
  // Insertion order of `wins` is the permanent seat order for the database, so existing keys keep their place.
  return {
    ...series,
    playerIds: [...series.playerIds, playerId],
    formerPlayerIds: series.formerPlayerIds.filter((id) => id !== playerId),
    wins: { ...series.wins, [playerId]: 0 },
  }
}

/** Drops a player from the series. Their pending vote no longer blocks a unanimous result. */
export function removeSeriesPlayer(series: SeriesState, playerId: PlayerId): SeriesState {
  if (!series.playerIds.includes(playerId) || series.status === 'complete') return series
  const next: SeriesState = {
    ...series,
    playerIds: series.playerIds.filter((id) => id !== playerId),
    formerPlayerIds: [...series.formerPlayerIds, playerId],
  }
  const wasLeader = series.leaderIds.includes(playerId)
  if (next.status === 'tiebreak' && wasLeader) {
    const remaining = next.leaderIds.filter((id) => id !== playerId && next.playerIds.includes(id))
    if (remaining.length === 1) return openExtension({ ...next, leaderIds: remaining }, remaining[0])
    if (remaining.length > 1) return { ...next, leaderIds: remaining }
    return settle({ ...next, status: 'active', leaderIds: [] })
  }
  if (next.status === 'extension-pending') {
    if (wasLeader) return settle({ ...next, status: 'active', leaderIds: [], extension: null })
    if (next.extension?.proposedBestOf !== null) return resolveIfUnanimous(next)
  }
  return next
}
