/**
 * The POC snapshot file.
 *
 * The in-memory adapter loses everything when the process re-evaluates its module
 * graph (a Next dev server compiling a route for the first time does exactly
 * that) or restarts. A reviewer then sees an empty queue and a submission "not
 * found" for something they were looking at a second earlier. These tests pin the
 * behaviour that fixes it: what one repository writes, the next one reads.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createFileRepository } from '@/infrastructure/database/file-repository'
import { loadConfig } from '@/lib/config'

let root: string
let file: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hqpm-store-'))
  file = join(root, 'nested', 'store.json')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** One plugin, version, submission and audit row — the shape a review queue needs. */
async function seed(repository: ReturnType<typeof createFileRepository>) {
  const user = await repository.upsertUser({ externalId: 'alice', displayName: 'Alice' })
  const plugin = await repository.createPlugin({
    name: '@fixture/stored',
    displayName: 'Stored',
    description: 'A plugin that must survive a restart.',
    category: 'library',
    iconUrl: null,
    authorId: user.id,
    repositoryUrl: null,
  })
  const version = await repository.createVersion({
    pluginId: plugin.id,
    version: '1.0.0',
    description: null,
    artifactUrl: 'https://www.eda.cn/a.zip',
    sha512: 'a'.repeat(128),
    artifactSize: 12,
    manifest: { name: '@fixture/stored', version: '1.0.0' },
    compatibility: {},
    status: 'PENDING',
  })
  const submission = await repository.createSubmission({
    pluginId: plugin.id,
    versionId: version.id,
    submitterId: user.id,
    artifactUrl: 'https://www.eda.cn/a.zip',
    artifactSha: 'a'.repeat(128),
    metadata: {
      displayName: 'Stored',
      description: 'A plugin that must survive a restart.',
      category: 'library',
      artifactSize: 12,
    },
  })
  await repository.upsertUser({ externalId: 'reviewer', displayName: 'Reviewer' })
  return { user, plugin, version, submission }
}

describe('file-backed repository', () => {
  it('reloads what a previous instance wrote, with dates intact', async () => {
    const first = createFileRepository(file)
    const seeded = await seed(first)

    const second = createFileRepository(file)
    const bundle = await second.getSubmissionBundle(seeded.submission.id)
    expect(bundle).not.toBeNull()
    expect(bundle?.plugin?.name).toBe('@fixture/stored')
    expect(bundle?.submitterName).toBe('Alice')
    expect(bundle?.version.version).toBe('1.0.0')

    // Dates are `Date` in memory, strings on disk: a reload must restore them or
    // every sort and every `toISOString()` in the UI breaks.
    expect(bundle?.submission.createdAt).toBeInstanceOf(Date)
    expect(bundle?.submission.createdAt.toISOString()).toBe(seeded.submission.createdAt.toISOString())
    expect(bundle?.version.publishedAt).toBeNull()
  })

  it('keeps the id sequence, so a reload cannot reuse an identifier', async () => {
    const first = createFileRepository(file)
    const seeded = await seed(first)

    const second = createFileRepository(file)
    const another = await second.createPlugin({
      name: '@fixture/after-restart',
      displayName: 'After',
      description: 'Created after a reload.',
      category: 'library',
      iconUrl: null,
      authorId: seeded.user.id,
      repositoryUrl: null,
    })
    expect(another.id).not.toBe(seeded.plugin.id)
    expect(another.id).not.toBe('plg_3')
  })

  it('persists a decision made inside a transaction', async () => {
    const first = createFileRepository(file)
    const seeded = await seed(first)
    await first.transaction(async (tx) => {
      await tx.updateSubmission(seeded.submission.id, { status: 'APPROVED' })
      await tx.updateVersion(seeded.version.id, { status: 'APPROVED', publishedAt: new Date() })
    })

    const second = createFileRepository(file)
    const bundle = await second.getSubmissionBundle(seeded.submission.id)
    expect(bundle?.submission.status).toBe('APPROVED')
    expect(bundle?.version.status).toBe('APPROVED')
    expect(bundle?.version.publishedAt).toBeInstanceOf(Date)
  })

  it('writes the snapshot atomically, leaving no partial file behind', async () => {
    const repository = createFileRepository(file)
    await repository.upsertUser({ externalId: 'alice', displayName: 'Alice' })
    const text = await readFile(file, 'utf8')
    expect(() => JSON.parse(text) as unknown).not.toThrow()
    expect(text).toMatch(/"users"/)
  })

  it('boots empty and moves an unusable snapshot aside instead of failing', async () => {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(root, 'nested'), { recursive: true })
    await writeFile(file, '{ this is not json')

    const repository = createFileRepository(file)
    expect(await repository.listUsers({ skip: 0, take: 10 })).toEqual({ items: [], total: 0 })

    // Preserved for inspection rather than silently overwritten.
    const aside = await readFile(`${file}.corrupt`, 'utf8')
    expect(aside).toBe('{ this is not json')

    // And the repository still works.
    await repository.upsertUser({ externalId: 'bob', displayName: 'Bob' })
    expect((await repository.listUsers({ skip: 0, take: 10 })).total).toBe(1)
  })
})

describe('POC store configuration', () => {
  const env = (overrides: Record<string, string> = {}) =>
    loadConfig({
      NODE_ENV: 'development',
      PUBLIC_BASE_URL: 'http://localhost:3090',
      ...overrides,
    } as NodeJS.ProcessEnv)

  it('defaults to a git-ignored file so a restart keeps the queue', () => {
    expect(env().pocStoreFile).toBe('.data/marketplace-store.json')
  })

  it('lets a deployment keep everything in memory', () => {
    expect(env({ POC_STORE_FILE: 'off' }).pocStoreFile).toBeUndefined()
    expect(env({ POC_STORE_FILE: 'none' }).pocStoreFile).toBeUndefined()
    expect(env({ POC_STORE_FILE: '' }).pocStoreFile).toBeUndefined()
  })

  it('accepts an explicit path', () => {
    expect(env({ POC_STORE_FILE: '/var/tmp/hq.json' }).pocStoreFile).toBe('/var/tmp/hq.json')
  })
})
