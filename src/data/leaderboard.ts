import type { RivalryClientOptions } from './rivalry'

export interface LeaderboardEntry {
  displayName: string
  gamesPlayed: number
  gameWins: number
  matchesPlayed: number
  matchWins: number
}

interface LeaderboardRow {
  display_name: string
  games_played: number
  game_wins: number
  matches_played: number
  match_wins: number
}

/**
 * Reads the global top players (ranked by game wins, then win rate, then name)
 * through the anonymous get_leaderboard RPC. The server clamps the limit to 1-50.
 */
export async function fetchLeaderboard(options: RivalryClientOptions, limit = 10): Promise<LeaderboardEntry[]> {
  const normalizedUrl = options.supabaseUrl.replace(/\/$/, '')
  const fetcher = options.fetch ?? globalThis.fetch
  const response = await fetcher(`${normalizedUrl}/rest/v1/rpc/get_leaderboard`, {
    method: 'POST',
    headers: {
      apikey: options.anonKey,
      // Legacy anon keys are JWTs and also go in Authorization; newer sb_publishable_ keys use only apikey.
      ...(options.anonKey.startsWith('eyJ') ? { authorization: `Bearer ${options.anonKey}` } : {}),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ p_limit: limit }),
  })

  if (!response.ok) {
    throw new Error(`Could not load leaderboard (${response.status})`)
  }

  const rows = await response.json() as LeaderboardRow[]
  return rows.map((row) => ({
    displayName: row.display_name,
    gamesPlayed: row.games_played,
    gameWins: row.game_wins,
    matchesPlayed: row.matches_played,
    matchWins: row.match_wins,
  }))
}

export type PlayerTotals = Omit<LeaderboardEntry, 'displayName'>

/**
 * Reads one player's true totals (a multiplayer game counts once), unlike summing
 * head-to-head rows. Unknown names resolve to zeros.
 */
export async function fetchPlayerTotals(options: RivalryClientOptions, playerName: string): Promise<PlayerTotals> {
  const normalizedUrl = options.supabaseUrl.replace(/\/$/, '')
  const fetcher = options.fetch ?? globalThis.fetch
  const response = await fetcher(`${normalizedUrl}/rest/v1/rpc/get_player_totals`, {
    method: 'POST',
    headers: {
      apikey: options.anonKey,
      // Legacy anon keys are JWTs and also go in Authorization; newer sb_publishable_ keys use only apikey.
      ...(options.anonKey.startsWith('eyJ') ? { authorization: `Bearer ${options.anonKey}` } : {}),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ p_player_name: playerName }),
  })

  if (!response.ok) {
    throw new Error(`Could not load player totals (${response.status})`)
  }

  const [row] = await response.json() as Omit<LeaderboardRow, 'display_name'>[]
  return {
    gamesPlayed: row?.games_played ?? 0,
    gameWins: row?.game_wins ?? 0,
    matchesPlayed: row?.matches_played ?? 0,
    matchWins: row?.match_wins ?? 0,
  }
}
