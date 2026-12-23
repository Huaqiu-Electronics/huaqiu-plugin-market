/**
 * File-backed repository for a checkout with no PostgreSQL.
 *
 * The in-memory adapter is correct but lives in the module graph, and a Next dev
 * server re-evaluates that graph when it compiles a route for the first time. A
 * submission that arrived through `/api/v1/artifacts` would then read as "no such
 * submission" from `/admin/submissions/[id]` — and the queue behind it would look
 * empty. That is indistinguishable from a deleted submission.
 *
 * So the POC demo persists the same state object to one JSON file: rewritten
 * atomically after every mutation, reloaded on boot. It is not a database and
 * makes no claim to be one — one process, one file, last writer wins — but it
 * survives a recompile, a `Ctrl-C` and a restart. `DATABASE_URL` replaces it in
 * production and `POC_STORE_FILE=off` disables it.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { logger } from '@/lib/logger'
import { createMemoryRepository, type MemoryState } from './memory-repository'
import type { MarketplaceRepository } from './repository'

/** Methods that change state. Reads never touch the file. */
const MUTATIONS: ReadonlySet<string> = new Set([
  'upsertUser',
  'createArtifact',
  'updateArtifact',
  'deleteArtifact',
  'createVersion',
  'updateVersion',
  'createUpload',
  'bindUpload',
  'createSubmission',
  'updateSubmission',
  'createReview',
  'createAudit',
])

/** Record fields that are `Date` in memory and a string on disk. */
const DATE_FIELDS: ReadonlySet<string> = new Set(['createdAt', 'updatedAt', 'publishedAt', 'submittedAt'])

function reviveDates<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (key, inner: unknown) =>
    DATE_FIELDS.has(key) && typeof inner === 'string' ? new Date(inner) : inner,
  ) as T
}

function load(file: string): Partial<MemoryState> | null {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    const parsed = reviveDates(JSON.parse(raw)) as Partial<MemoryState>
    if (typeof parsed !== 'object' || parsed === null) throw new Error('not an object')
    return parsed
  } catch (error) {
    // Keep the damaged file for inspection instead of overwriting it on the next
    // save. Booting with an empty store is worse than nothing only if nobody
    // notices, so say so loudly.
    const aside = `${file}.corrupt-${Date.now()}`
    try {
      renameSync(file, aside)
      logger.error('POC store snapshot was unreadable; moved aside and starting empty', {
        file,
        movedTo: aside,
        error: error instanceof Error ? error.message : String(error),
      })
    } catch {
      logger.error('POC store snapshot was unreadable and could not be moved aside', { file })
    }
    return null
  }
}

/**
 * Build a repository that keeps its state in one JSON file.
 *
 * @param file - path of the snapshot file.
 */
export function createFileRepository(file: string): MarketplaceRepository {
  const inner = createMemoryRepository()
  const loaded = load(file)
  if (loaded !== null) {
    Object.assign(inner.__state, loaded)
    // Snapshots written by an older build may lack categories; never serve an
    // empty category list because of an upgrade.
    if (!Array.isArray(inner.__state.categories) || inner.__state.categories.length === 0) {
      inner.seedCategories()
    }
  }

  const save = (): void => {
    try {
      mkdirSync(dirname(file), { recursive: true })
      // Write-then-rename: a crash mid-write leaves the previous snapshot
      // intact instead of a truncated file that would fail to parse next boot.
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, JSON.stringify(inner.__state))
      renameSync(temporary, file)
    } catch (error) {
      logger.warn('could not write the POC repository snapshot', {
        file,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return new Proxy(inner as MarketplaceRepository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown
      if (typeof value !== 'function') return value
      const name = String(property)
      // `transaction` hands the caller the raw repository, so the mutations
      // inside it are not seen by this proxy: snapshot once, after it resolves.
      if (name !== 'transaction' && !MUTATIONS.has(name)) {
        return (value as (...args: unknown[]) => unknown).bind(target)
      }
      return async (...args: unknown[]): Promise<unknown> => {
        const result = await (value as (...args: unknown[]) => Promise<unknown>).apply(target, args)
        save()
        return result
      }
    },
  })
}
