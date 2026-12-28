/**
 * Supabase result tracking.
 *
 * Room logic appends `TrackingCall`s to the room's outbox as things happen.
 * The Durable Object delivers them in order, retrying with backoff, so a slow
 * or unavailable database never blocks a game. Every call is idempotent on the
 * database side (stable authority IDs and sequences), so retries are safe.
 */

import type { Card } from '../../shared/engine/cards'
import { scoreHand } from '../../shared/engine/scoring'
import type { GameResult, PlayerId } from '../../shared/engine/types'
import { seriesSeat, type SeriesState } from '../../shared/engine/series'

export type TrackingFunction =
  | 'start_tracked_match'
  | 'add_match_player'
  | 'leave_match_player'
  | 'record_completed_game'
  | 'change_match_best_of'
  | 'offer_match_extension'
  | 'vote_match_extension'
  | 'complete_tracked_match'

export interface TrackingCall {
  id: string
  fn: TrackingFunction
  args: Record<string, unknown>
  attempts: number
  /** Epoch ms before which this call should not be retried. */
  notBefore: number
}

export const MAX_TRACKING_ATTEMPTS = 10

export function retryDelayMs(attempts: number): number {
  return Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 60 * 60 * 1000)
}

export interface TrackingIds {
  room: string
  match: (seriesNumber: number) => string
  game: (gameNumber: number) => string
}

/** Authority IDs are unique per room instance, so a reused room code never collides. */
export function trackingIds(roomCode: string, instanceId: string): TrackingIds {
  const room = `${roomCode}-${instanceId}`
  return { room, match: (series) => `${room}-s${series}`, game: (game) => `${room}-g${game}` }
}

type Call = Pick<TrackingCall, 'fn' | 'args'>

export function startMatchCall(ids: TrackingIds, series: SeriesState, nameOf: (id: PlayerId) => string): Call {
  return {
    fn: 'start_tracked_match',
    args: {
      p_authority_match_id: ids.match(series.number),
      p_authority_room_id: ids.room,
      p_best_of: series.bestOf,
      p_players: series.playerIds.map((id) => ({ display_name: nameOf(id), seat: seriesSeat(series, id) })),
    },
  }
}

export function addPlayerCall(ids: TrackingIds, series: SeriesState, playerId: PlayerId, name: string): Call {
  return { fn: 'add_match_player', args: { p_authority_match_id: ids.match(series.number), p_display_name: name, p_seat: seriesSeat(series, playerId) } }
}

export function leavePlayerCall(ids: TrackingIds, series: SeriesState, name: string): Call {
  return { fn: 'leave_match_player', args: { p_authority_match_id: ids.match(series.number), p_display_name: name } }
}

export function changeBestOfCall(ids: TrackingIds, series: SeriesState, changedBy: string): Call {
  return {
    fn: 'change_match_best_of',
    args: { p_authority_match_id: ids.match(series.number), p_sequence: series.changeSequence, p_best_of: series.bestOf, p_changed_by_name: changedBy },
  }
}

export function offerExtensionCall(ids: TrackingIds, series: SeriesState): Call {
  return {
    fn: 'offer_match_extension',
    args: { p_authority_match_id: ids.match(series.number), p_sequence: series.extension!.sequence, p_proposed_best_of: series.extension!.proposedBestOf },
  }
}

export function voteCall(ids: TrackingIds, series: SeriesState, sequence: number, name: string, accept: boolean): Call {
  return { fn: 'vote_match_extension', args: { p_authority_match_id: ids.match(series.number), p_sequence: sequence, p_player_name: name, p_accepted: accept } }
}

export function completeMatchCall(ids: TrackingIds, series: SeriesState, winnerName: string): Call {
  return { fn: 'complete_tracked_match', args: { p_authority_match_id: ids.match(series.number), p_winner_name: winnerName } }
}

/**
 * One finished game. Removed players are recorded as losers with the score of
 * the hand they held when removed.
 */
export function recordGameCall(input: {
  ids: TrackingIds
  series: SeriesState
  gameNumber: number
  startedAt: string
  result: GameResult
  nameOf: (id: PlayerId) => string
}): Call {
  const { ids, series, result, nameOf } = input
  const { score } = result
  const finished = score.standings.map((standing) => ({
    display_name: nameOf(standing.playerId),
    seat: seriesSeat(series, standing.playerId),
    score: standing.score,
    card_count: result.hands[standing.playerId]?.length ?? 0,
    winner: score.winnerIds.includes(standing.playerId),
    called_cambio: standing.playerId === score.callerId,
  }))
  const removed = result.removedPlayerIds.map((id) => {
    const hand: Card[] = result.removedHands[id] ?? []
    return { display_name: nameOf(id), seat: seriesSeat(series, id), score: scoreHand(hand), card_count: hand.length, winner: false, called_cambio: false }
  })
  return {
    fn: 'record_completed_game',
    args: {
      p_authority_game_id: ids.game(input.gameNumber),
      p_authority_room_id: ids.room,
      p_authority_match_id: ids.match(series.number),
      p_game_number: series.gamesPlayed,
      p_caller_name: nameOf(score.callerId),
      p_started_at: input.startedAt,
      p_players: [...finished, ...removed],
    },
  }
}

export interface SupabaseConfig {
  url: string
  serviceKey: string
}

export type DeliveryResult = { ok: true } | { ok: false; retryable: boolean; message: string }

/** Calls a Postgres function through Supabase's REST API with the server-only key. */
export async function deliver(config: SupabaseConfig, call: { fn: TrackingFunction | 'get_leaderboard'; args: Record<string, unknown> }, fetchImpl: typeof fetch = fetch): Promise<DeliveryResult> {
  const headers: Record<string, string> = { 'content-type': 'application/json', apikey: config.serviceKey }
  // Legacy service_role keys are JWTs and also go in Authorization. Newer sb_secret_ keys use only the apikey header.
  if (config.serviceKey.startsWith('eyJ')) headers.authorization = `Bearer ${config.serviceKey}`
  let response: Response
  try {
    response = await fetchImpl(`${config.url.replace(/\/$/, '')}/rest/v1/rpc/${call.fn}`, { method: 'POST', headers, body: JSON.stringify(call.args) })
  } catch (error) {
    return { ok: false, retryable: true, message: error instanceof Error ? error.message : 'Network error' }
  }
  if (response.ok) return { ok: true }
  const text = await response.text().catch(() => '')
  const retryable = response.status >= 500 || response.status === 408 || response.status === 429
  return { ok: false, retryable, message: `${response.status} ${text.slice(0, 300)}` }
}
