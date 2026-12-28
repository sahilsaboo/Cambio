import { describe, expect, it, vi } from 'vitest'
import { pingDatabase } from './keepalive'

const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_abc' }

describe('pingDatabase', () => {
  it('runs one read-only query', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('[]'))
    await pingDatabase(env, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://x.supabase.co/rest/v1/rpc/get_leaderboard')
    expect(init?.body).toBe('{"p_limit":1}')
  })

  it('throws when the database rejects the query, so the cron run shows as failed', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('paused', { status: 540 }))
    await expect(pingDatabase(env, fetchImpl)).rejects.toThrow('540 paused')
  })

  it('throws without calling anything when credentials are missing', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    await expect(pingDatabase({}, fetchImpl)).rejects.toThrow('not set')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
