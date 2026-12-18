import { describe, expect, it } from 'vitest'
import { deliver, retryDelayMs, trackingIds } from './tracking'

function capture(status: number, body = '') {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(body, { status })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

describe('deliver', () => {
  it('posts to the RPC endpoint with the server key', async () => {
    const { calls, fetchImpl } = capture(200)
    const result = await deliver({ url: 'https://x.supabase.co/', serviceKey: 'sb_secret_abc' }, { fn: 'complete_tracked_match', args: { p_a: 1 } }, fetchImpl)
    expect(result).toEqual({ ok: true })
    expect(calls[0].url).toBe('https://x.supabase.co/rest/v1/rpc/complete_tracked_match')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.apikey).toBe('sb_secret_abc')
    expect(headers.authorization).toBeUndefined()
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ p_a: 1 })
  })

  it('also sends a legacy JWT service key as a bearer token', async () => {
    const { calls, fetchImpl } = capture(204)
    await deliver({ url: 'https://x', serviceKey: 'eyJhbGciOi.test' }, { fn: 'start_tracked_match', args: {} }, fetchImpl)
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer eyJhbGciOi.test')
  })

  it('retries server and network errors but not bad requests', async () => {
    expect(await deliver({ url: 'https://x', serviceKey: 'k' }, { fn: 'start_tracked_match', args: {} }, capture(503).fetchImpl))
      .toMatchObject({ ok: false, retryable: true })
    expect(await deliver({ url: 'https://x', serviceKey: 'k' }, { fn: 'start_tracked_match', args: {} }, capture(400, 'bad').fetchImpl))
      .toMatchObject({ ok: false, retryable: false, message: '400 bad' })
    const offline = (async () => { throw new Error('offline') }) as unknown as typeof fetch
    expect(await deliver({ url: 'https://x', serviceKey: 'k' }, { fn: 'start_tracked_match', args: {} }, offline))
      .toMatchObject({ ok: false, retryable: true, message: 'offline' })
  })
})

describe('helpers', () => {
  it('backs off exponentially up to an hour', () => {
    expect(retryDelayMs(1)).toBe(5_000)
    expect(retryDelayMs(2)).toBe(10_000)
    expect(retryDelayMs(30)).toBe(3_600_000)
  })

  it('builds IDs unique to the room instance', () => {
    const ids = trackingIds('BKQZ', 'a1b2c3d4')
    expect([ids.room, ids.match(2), ids.game(7)]).toEqual(['BKQZ-a1b2c3d4', 'BKQZ-a1b2c3d4-s2', 'BKQZ-a1b2c3d4-g7'])
  })
})
