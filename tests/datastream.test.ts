/**
 * Which artifact source a process gets, and why.
 *
 * The regression these tests pin: the source used to be chosen from
 * `DATABASE_URL`, so a checkout without PostgreSQL refused every submission with
 * "the artifact is not available from the stub source" — naming an internal
 * adapter instead of telling an honest publisher what happened. Verification is
 * an HTTP read of a public URL; the database decides only whether a submission
 * survives a restart.
 */
import { describe, expect, it } from 'vitest'
import { loadConfig } from '@/lib/config'
import { datastreamSourceFor } from '@/infrastructure/datastream'

const config = (overrides: Record<string, string> = {}) =>
  loadConfig({ NODE_ENV: 'test', ...overrides } as NodeJS.ProcessEnv)

describe('artifact source selection', () => {
  it('uses the network source when no database is configured', () => {
    const loaded = config()
    expect(loaded.databaseUrl).toBeUndefined()
    expect(loaded.artifactSource).toBe('http')
    expect(datastreamSourceFor(loaded).name).toBe('http')
  })

  it('uses the network source when a database is configured', () => {
    const loaded = config({ DATABASE_URL: 'postgresql://market:market@localhost:5432/market' })
    expect(datastreamSourceFor(loaded).name).toBe('http')
  })

  it('refuses everything only when offline is asked for explicitly', () => {
    const loaded = config({ ARTIFACT_SOURCE: 'offline' })
    expect(datastreamSourceFor(loaded).name).toBe('stub')
  })

  it('treats an empty value as unset rather than failing the boot', () => {
    // `docker compose` passes a declared-but-unset variable as ''.
    const loaded = config({ ARTIFACT_SOURCE: '', DATABASE_URL: '' })
    expect(loaded.artifactSource).toBe('http')
    expect(loaded.databaseUrl).toBeUndefined()
    expect(datastreamSourceFor(loaded).name).toBe('http')
  })
})
