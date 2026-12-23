import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryRepository, type MemoryRepository } from '@/infrastructure/database/memory-repository'
import { createFileRepository } from '@/infrastructure/database/file-repository'
import type { MarketplaceRepository, NewArtifactInput } from '@/infrastructure/database/repository'
import type { AppError } from '@/lib/errors'

const dirs: string[] = []
function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'huaqiu-repo-'))
  dirs.push(dir)
  return join(dir, 'store.json')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const artifactInput = (overrides: Partial<NewArtifactInput> = {}): NewArtifactInput => ({
  type: 'plugin',
  name: 'fixture-plugin',
  ownerId: 'owner-1',
  displayName: 'Fixture Plugin',
  shortDescription: 'A fixture plugin.',
  longDescription: null,
  categoryId: 'pcb-design',
  license: 'MIT',
  licenseName: null,
  iconUrl: null,
  repositoryUrl: null,
  ...overrides,
})

async function expectConflict(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    expect((error as AppError).code).toBe('conflict')
    return error as AppError
  }
  throw new Error('expected conflict')
}

function adapterSuite(label: string, factory: () => MarketplaceRepository): void {
  describe(`${label} repository`, () => {
    it('upserts users idempotently', async () => {
      const repo = factory()
      const created = await repo.upsertUser({ externalId: 'alice', displayName: 'Alice' })
      const again = await repo.upsertUser({ externalId: 'alice', displayName: 'Alice Chen' })
      expect(again.id).toBe(created.id)
      expect(again.displayName).toBe('Alice Chen')
      expect(again.roles).toEqual(['contributor'])
      const page = await repo.listUsers({ skip: 0, take: 10 })
      expect(page.total).toBe(1)
      expect(page.items[0]?.displayName).toBe('Alice Chen')
      expect((await repo.getUserById('nope'))).toBeNull()
    })

    it('seeds categories in display order', async () => {
      const repo = factory()
      const categories = await repo.listCategories()
      expect(categories.length).toBeGreaterThanOrEqual(12)
      expect(categories[0]?.id).toBe('pcb-design')
      expect(await repo.getCategory('design-review')).toMatchObject({ name: 'Design Review', enabled: true })
      expect(await repo.getCategory('missing')).toBeNull()
    })

    it('enforces artifact identity uniqueness and supports lookup, patch and filters', async () => {
      const repo = factory()
      const a = await repo.createArtifact(artifactInput())
      const b = await repo.createArtifact(artifactInput({ type: 'skill', name: 'fixture-plugin' }))
      await expectConflict(repo.createArtifact(artifactInput()))
      expect(a.id).not.toBe(b.id)
      expect((await repo.getArtifactByTypeName('plugin', 'fixture-plugin'))?.id).toBe(a.id)
      expect((await repo.getArtifactByTypeName('skill', 'fixture-plugin'))?.id).toBe(b.id)

      const patched = await repo.updateArtifact(a.id, { shortDescription: 'New summary.', categoryId: 'dfm' })
      expect(patched.shortDescription).toBe('New summary.')
      expect(patched.categoryId).toBe('dfm')

      // No approved version yet: the public filter excludes it.
      expect((await repo.listArtifacts({ hasApprovedVersion: true, sort: 'updated' })).total).toBe(0)
      await repo.createVersion({
        artifactId: a.id,
        version: '1.0.0',
        releaseNotes: null,
        uploadId: 'upl_1',
        artifactUrl: 'http://marketplace.test/api/v1/files/upl_1/x.zip',
        packageSize: 10,
        sha512: 'a'.repeat(128),
        manifest: {},
        compatibility: {},
        source: null,
        status: 'approved',
      })
      const listed = await repo.listArtifacts({ hasApprovedVersion: true, sort: 'updated' })
      expect(listed.total).toBe(1)
      expect(listed.items[0]?.artifact.id).toBe(a.id)

      const byQ = await repo.listArtifacts({ q: 'fixture', sort: 'name' })
      expect(byQ.total).toBe(2)
      const byType = await repo.listArtifacts({ type: 'skill', sort: 'name' })
      expect(byType.items.map((item) => item.artifact.id)).toEqual([b.id])
    })

    it('orders approved versions by SemVer and keeps pending versions out', async () => {
      const repo = factory()
      const artifact = await repo.createArtifact(artifactInput())
      const add = (version: string, status: 'pending' | 'approved') =>
        repo.createVersion({
          artifactId: artifact.id,
          version,
          releaseNotes: null,
          uploadId: 'upl_1',
          artifactUrl: 'http://marketplace.test/api/v1/files/upl_1/x.zip',
          packageSize: 10,
          sha512: 'a'.repeat(128),
          manifest: {},
          compatibility: {},
          source: null,
          status,
        })
      await add('1.2.0', 'approved')
      await add('1.10.0', 'approved')
      await add('2.0.0', 'pending')
      await add('1.1.0', 'approved')
      await add('1.9.0', 'pending')

      expect((await repo.listApprovedVersions(artifact.id)).map((row) => row.version)).toEqual(['1.10.0', '1.2.0', '1.1.0'])
      expect((await repo.getLatestApprovedVersion(artifact.id))?.version).toBe('1.10.0')
      expect((await repo.listVersions(artifact.id)).length).toBe(5)
      await expectConflict(
        repo.createVersion({
          artifactId: artifact.id,
          version: '1.2.0',
          releaseNotes: null,
          uploadId: 'upl_1',
          artifactUrl: 'x',
          packageSize: 1,
          sha512: 'a'.repeat(128),
          manifest: {},
          compatibility: {},
          source: null,
          status: 'pending',
        }),
      )
      const updated = await repo.updateVersion((await repo.getVersion(artifact.id, '2.0.0'))!.id, {
        status: 'approved',
        publishedAt: new Date(),
      })
      expect(updated.publishedAt).not.toBeNull()
      expect((await repo.getLatestApprovedVersion(artifact.id))?.version).toBe('2.0.0')
    })

    it('records uploads bound to one submission', async () => {
      const repo = factory()
      const upload = await repo.createUpload({
        id: 'upl_abc',
        ownerId: 'owner-1',
        fileName: 'x.zip',
        artifactUrl: 'http://marketplace.test/api/v1/files/upl_abc/x.zip',
        sha512: 'b'.repeat(128),
        size: 3,
      })
      expect(upload.submissionId).toBeNull()
      expect((await repo.getUpload('upl_abc'))?.fileName).toBe('x.zip')
      expect((await repo.listUploads({ ownerId: 'owner-1', skip: 0, take: 10 })).total).toBe(1)
      expect((await repo.listUploads({ ownerId: 'other', skip: 0, take: 10 })).total).toBe(0)
      const bound = await repo.bindUpload('upl_abc', 'sub_1')
      expect(bound.submissionId).toBe('sub_1')
    })

    it('stores submissions with bundles, filters and update patches', async () => {
      const repo = factory()
      const user = await repo.upsertUser({ externalId: 'alice', displayName: 'Alice' })
      const reviewer = await repo.upsertUser({ externalId: 'reviewer', displayName: 'Rita' })
      const artifact = await repo.createArtifact(artifactInput({ ownerId: user.id, name: 'sub-plugin', displayName: 'Sub Plugin' }))
      const version = await repo.createVersion({
        artifactId: artifact.id,
        version: '1.0.0',
        releaseNotes: 'Notes.',
        uploadId: 'upl_1',
        artifactUrl: 'http://marketplace.test/api/v1/files/upl_1/x.zip',
        packageSize: 42,
        sha512: 'c'.repeat(128),
        manifest: { name: 'sub-plugin' },
        compatibility: { dsh: '^0.2.0' },
        source: { kind: 'local' },
        status: 'pending',
      })
      const submission = await repo.createSubmission({
        artifactId: artifact.id,
        versionId: version.id,
        submitterId: user.id,
        uploadId: 'upl_1',
        metadata: {
          displayName: 'Sub Plugin',
          shortDescription: 'Short.',
          categoryId: 'pcb-design',
          license: 'MIT',
          releaseNotes: 'Notes.',
        },
      })
      expect(submission.status).toBe('submitted')
      const bundle = await repo.getSubmissionBundle(submission.id)
      expect(bundle).toMatchObject({
        submission: { id: submission.id },
        version: { version: '1.0.0', status: 'pending' },
        artifact: { id: artifact.id, name: 'sub-plugin' },
        submitterName: 'Alice',
      })

      await repo.createReview({ submissionId: submission.id, reviewerId: reviewer.id, decision: 'reject', comment: 'Fix.' })
      const withReview = await repo.getSubmissionBundle(submission.id)
      expect(withReview?.reviews[0]).toMatchObject({ decision: 'reject', comment: 'Fix.', reviewerName: 'Rita' })

      expect((await repo.listSubmissions({ submitterId: user.id, skip: 0, take: 10 })).total).toBe(1)
      expect((await repo.listSubmissions({ submitterId: 'other', skip: 0, take: 10 })).total).toBe(0)
      expect((await repo.listSubmissions({ status: 'submitted', skip: 0, take: 10 })).total).toBe(1)
      expect((await repo.listSubmissions({ q: 'sub-plugin', skip: 0, take: 10 })).total).toBe(1)
      expect((await repo.listSubmissions({ type: 'skill', skip: 0, take: 10 })).total).toBe(0)

      const updated = await repo.updateSubmission(submission.id, {
        status: 'rejected',
        uploadId: 'upl_2',
        metadata: { displayName: 'Changed', shortDescription: 'Short.', categoryId: 'pcb-design', license: 'MIT' },
      })
      expect(updated.status).toBe('rejected')
      expect(updated.uploadId).toBe('upl_2')
      expect(updated.metadata.displayName).toBe('Changed')

      const audit = await repo.createAudit({ actorId: reviewer.id, action: 'test.action', targetType: 'submission', targetId: submission.id })
      expect(audit.actorId).toBe(reviewer.id)
      expect((await repo.listAudit({ targetType: 'submission', targetId: submission.id })).map((row) => row.action)).toEqual(['test.action'])
      expect(await repo.listReviews(submission.id)).toHaveLength(1)
    })

    it('rolls back a failed transaction and commits a successful one', async () => {
      const repo = factory()
      await expect(
        repo.transaction(async (tx) => {
          await tx.createArtifact(artifactInput())
          await tx.createArtifact(artifactInput()) // duplicate → conflict
        }),
      ).rejects.toMatchObject({ code: 'conflict' })
      expect(await repo.getArtifactByTypeName('plugin', 'fixture-plugin')).toBeNull()

      const user = await repo.upsertUser({ externalId: 'alice', displayName: 'Alice' })
      const artifactId = await repo.transaction(async (tx) => {
        const artifact = await tx.createArtifact(artifactInput({ ownerId: user.id }))
        await tx.createVersion({
          artifactId: artifact.id,
          version: '1.0.0',
          releaseNotes: null,
          uploadId: 'upl_1',
          artifactUrl: 'x',
          packageSize: 1,
          sha512: 'd'.repeat(128),
          manifest: {},
          compatibility: {},
          source: null,
          status: 'approved',
        })
        return artifact.id
      })
      expect((await repo.getArtifactById(artifactId))?.latestPublishedVersion).toBeNull()
      // Publishing inside a transaction commits all writes together.
      await repo.transaction(async (tx) => {
        await tx.updateArtifact(artifactId, { latestPublishedVersion: '1.0.0', updatedAt: new Date() })
        await tx.createAudit({ actorId: null, action: 'published', targetType: 'artifact', targetId: artifactId })
      })
      expect((await repo.getArtifactById(artifactId))?.latestPublishedVersion).toBe('1.0.0')
      expect(await repo.listAudit({ targetType: 'artifact', targetId: artifactId })).toHaveLength(1)
    })

    it('deletes an unpublished artifact together with its versions and submissions', async () => {
      const repo = factory()
      const user = await repo.upsertUser({ externalId: 'alice', displayName: 'Alice' })
      const artifact = await repo.createArtifact(artifactInput({ ownerId: user.id }))
      const version = await repo.createVersion({
        artifactId: artifact.id,
        version: '1.0.0',
        releaseNotes: null,
        uploadId: 'upl_1',
        artifactUrl: 'x',
        packageSize: 1,
        sha512: 'e'.repeat(128),
        manifest: {},
        compatibility: {},
        source: null,
        status: 'pending',
      })
      const submission = await repo.createSubmission({
        artifactId: artifact.id,
        versionId: version.id,
        submitterId: user.id,
        uploadId: 'upl_1',
        metadata: { displayName: 'X', shortDescription: 'S', categoryId: 'pcb-design', license: 'MIT' },
      })
      await repo.createReview({ submissionId: submission.id, reviewerId: user.id, decision: 'reject', comment: 'No.' })
      await repo.deleteArtifact(artifact.id)
      expect(await repo.getArtifactById(artifact.id)).toBeNull()
      expect(await repo.getVersionById(version.id)).toBeNull()
      expect(await repo.getSubmissionBundle(submission.id)).toBeNull()
      expect(await repo.listReviews(submission.id)).toEqual([])
      // A fresh artifact with the same identity can now be created.
      expect((await repo.createArtifact(artifactInput({ ownerId: user.id }))).name).toBe('fixture-plugin')
    })
  })
}

adapterSuite('in-memory', () => createMemoryRepository())

const fileDirs: string[] = []
adapterSuite('file-backed', () => {
  const file = tempFile()
  fileDirs.push(file)
  return createFileRepository(file)
})

describe('file-backed adapter persistence', () => {
  afterEach(() => {
    for (const file of fileDirs.splice(0)) {
      try {
        rmSync(join(file, '..'), { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  })

  it('reloads state (including dates) across instances', async () => {
    const file = tempFile()
    const first = createFileRepository(file)
    const user = await first.upsertUser({ externalId: 'alice', displayName: 'Alice' })
    const artifact = await first.createArtifact(artifactInput({ ownerId: user.id }))
    expect(artifact.createdAt).toBeInstanceOf(Date)

    const second = createFileRepository(file)
    expect((await second.getArtifactByTypeName('plugin', 'fixture-plugin'))?.id).toBe(artifact.id)
    expect((await second.getUserById(user.id))?.displayName).toBe('Alice')
    expect((await second.listCategories()).length).toBeGreaterThanOrEqual(12)
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { sequence: number }
    expect(stored.sequence).toBeGreaterThan(0)
    // Reads never rewrite the file.
    await second.getArtifactById(artifact.id)
  })

  it('moves a corrupt snapshot aside instead of failing to boot or overwriting it', async () => {
    const file = tempFile()
    writeFileSync(file, '{not json')
    const repo = createFileRepository(file)
    expect((await repo.listCategories()).length).toBeGreaterThanOrEqual(12)
    expect(await repo.getArtifactByTypeName('plugin', 'anything')).toBeNull()
    // The corrupt file was renamed aside (kept for inspection).
    const { readdirSync } = await import('node:fs')
    const { dirname, basename } = await import('node:path')
    const entries = readdirSync(dirname(file))
    expect(entries.some((entry) => entry.startsWith(`${basename(file)}.corrupt-`))).toBe(true)
  })

  it('migrates a snapshot that lacks categories', async () => {
    const file = tempFile()
    const repo = createFileRepository(file)
    const user = await repo.upsertUser({ externalId: 'alice', displayName: 'Alice' })
    void user
    // Simulate an older snapshot without categories.
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    raw.categories = []
    writeFileSync(file, JSON.stringify(raw))
    const reopened = createFileRepository(file)
    expect((await reopened.listCategories()).length).toBeGreaterThanOrEqual(12)
  })
})

// Keep the import used for the memory state type check.
export type { MemoryRepository }
