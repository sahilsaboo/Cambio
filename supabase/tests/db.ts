/**
 * Spins up an in-memory Postgres (PGlite) with Supabase's roles and applies
 * every migration in order, so the tracking SQL can be tested without Docker.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations')

export async function createTrackingDb(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pgcrypto } })
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema if not exists extensions;
  `)
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'))
  }
  return db
}

/** Calls a function with named arguments, like PostgREST's /rpc endpoint. */
export async function rpc<T = unknown>(db: PGlite, fn: string, args: Record<string, unknown>, role = 'service_role'): Promise<T> {
  const names = Object.keys(args)
  const params = names.map((name) => {
    const value = args[name]
    return value !== null && typeof value === 'object' ? JSON.stringify(value) : value
  })
  const call = `select public.${fn}(${names.map((name, index) => `${name} => $${index + 1}`).join(', ')}) as result`
  await db.exec(`set role ${role}`)
  try {
    const { rows } = await db.query<{ result: T }>(call, params)
    return rows[0]?.result as T
  } finally {
    await db.exec('reset role')
  }
}
