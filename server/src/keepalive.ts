/**
 * Keeps the free-tier Supabase project from being paused.
 *
 * Supabase pauses free projects that see too little database activity over 7
 * days. The Worker's cron trigger (see wrangler.toml) runs one small read-only
 * query on a schedule, so quiet weeks without games still count as active.
 */

import { deliver } from './tracking'
import type { Env } from './types'

/** Throws on failure, so Cloudflare marks the cron run as failed instead of hiding it. */
export async function pingDatabase(env: Pick<Env, 'SUPABASE_URL' | 'SUPABASE_SERVICE_ROLE_KEY'>, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Supabase keepalive skipped: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set.')
  }
  const config = { url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY }
  const result = await deliver(config, { fn: 'get_leaderboard', args: { p_limit: 1 } }, fetchImpl)
  if (!result.ok) throw new Error(`Supabase keepalive failed: ${result.message}`)
  console.log('Supabase keepalive ok')
}
