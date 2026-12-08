/**
 * File-backed repository for a checkout with no PostgreSQL.
 *
 * The in-memory adapter is correct but lives in the module graph, and a Next dev
 * server re-evaluates that graph when it compiles a route for the first time. A
 * submission that arrived through `/api/v1/submissions` then reads as "no such
 * submission" from `/admin/submissions/[id]` — and the queue behind it looks
 * empty. That is indistinguishable from a deleted submission, which is the worst
 * possible way to learn about module lifetime.
 *
 * So the POC demo persists the same `State` object to one JSON file: rewritten
 * atomically after every mutation, reloaded on boot. It is not a database and
 * makes no claim to be one — one process, one file, last writer wins — but it
 * survives a recompile, a `Ctrl-C` and a restart, which is what reviewing a
 * queue by hand actually needs. `DATABASE_URL` replaces it in production and
 * `POC_STORE_FILE=off` disables it.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { logger } from '@/lib/logger'
import { createMemoryRepository } from './memory-repository'
import type { MarketplaceRepository } from './repository'

/**
 * Methods that change state. Anything else is a read and does not touch the
 * file, so the common path stays a plain in-memory call.
 */
const MUTATIONS: ReadonlySet<string> = new Set([
  'upsertUser',
  'createPlugin',
  'updatePlugin',
  'createVersion',
  'updateVersion',
  'createSubmission',
  'updateSubmission',
  'replaceSubmissionArtifact',
  'createReview',
  'createAudit',
])

/** Record fields that are `Date` in memory and a string on disk. */
const DATE_FIELDS: ReadonlySet<string> = new Set(['createdAt', 'updatedAt', 'publishedAt'])

function reviveDates<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (key, inner: unknown) =>
    DATE_FIELDS.has(key) && typeof inner === 'string' ? new Date(inner) : inner,
  ) as T
}

/**
 * Build a repository that keeps its state in one JSON file.
 *
 * @param file - absolute path of the snapshot file.
 * @throws nothing: an unreadable or corrupt snapshot is reported and ignored, so
 *   a damaged file cannot stop the process from booting. A corrupt file is moved
 *   aside rather than overwritten, so it can still be inspected.
 */
export function createFileRepository(file: string): MarketplaceRepository {
  const inner = createMemoryRepository()

  const loaded = load(file)
  if (loaded !== null) {
    Object.assign(inner.__state, loaded)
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
      // The request that triggered this already succeeded in memory; failing it
      // now would be worse than a snapshot that is one mutation behind.
      logger.warn('could not write the POC repository snapshot', {
        file,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const repository: MarketplaceRepository = new Proxy(inner as MarketplaceRepository, {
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

  return repository
}

/** Read a snapshot, tolerating every way one can be unusable. */
function load(file: string): Record<string, unknown> | null {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('the snapshot is not a JSON object')
    }
    const revived = reviveDates(parsed) as Record<string, unknown>
    const shape = ['users', 'plugins', 'versions', 'submissions', 'reviews', 'audits'] as const
    for (const key of shape) {
      if (!Array.isArray(revived[key])) throw new Error(`the snapshot has no ${key} array`)
    }
    if (typeof revived.sequence !== 'number') throw new Error('the snapshot has no sequence counter')
    logger.info('POC repository loaded', {
      file,
      submissions: (revived.submissions as unknown[]).length,
    })
    return revived
  } catch (error) {
    const aside = `${file}.corrupt`
    try {
      renameSync(file, aside)
    } catch {
      // Nothing better to do; the message below still explains the situation.
    }
    logger.warn('POC repository snapshot is unusable; starting empty', {
      file,
      movedTo: aside,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}
