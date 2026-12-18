export interface RivalrySummary {
  opponentName: string
  gamesPlayed: number
  gameWins: number
  gameLosses: number
  gameDraws: number
  matchesPlayed: number
  matchWins: number
  matchLosses: number
  matchDraws: number
}

interface RivalrySummaryRow {
  opponent_name: string
  games_played: number
  game_wins: number
  game_losses: number
  game_draws: number
  matches_played: number
  match_wins: number
  match_losses: number
  match_draws: number
}

export interface RivalryClientOptions {
  supabaseUrl: string
  anonKey: string
  fetch?: typeof globalThis.fetch
}

/**
 * Reads aggregate rivalry data through the only anonymous tracking RPC.
 * The anonymous key is intentionally suitable for browser use; never pass the
 * Supabase service-role key to this helper or otherwise include it in the app.
 */
export async function fetchRivalrySummary(
  options: RivalryClientOptions,
  playerName: string,
): Promise<RivalrySummary[]> {
  const normalizedUrl = options.supabaseUrl.replace(/\/$/, '')
  const fetcher = options.fetch ?? globalThis.fetch
  const response = await fetcher(`${normalizedUrl}/rest/v1/rpc/get_rivalry_summary`, {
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
    throw new Error(`Could not load rivalry summary (${response.status})`)
  }

  const rows = await response.json() as RivalrySummaryRow[]
  return rows.map((row) => ({
    opponentName: row.opponent_name,
    gamesPlayed: row.games_played,
    gameWins: row.game_wins,
    gameLosses: row.game_losses,
    gameDraws: row.game_draws,
    matchesPlayed: row.matches_played,
    matchWins: row.match_wins,
    matchLosses: row.match_losses,
    matchDraws: row.match_draws,
  }))
}
