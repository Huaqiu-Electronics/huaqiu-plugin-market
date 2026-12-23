import { describe, expect, it } from 'vitest'
import { harness, actorFor } from './support/harness'
import { publish, reviewer, admin, contributor } from './support/flow'
import { pluginZip, skillZip } from './support/zip'
import type { AppError } from '@/lib/errors'

async function expectCode(promise: Promise<unknown>, code: string): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    expect((error as AppError).code).toBe(code)
    return error as AppError
  }
  throw new Error(`expected refusal ${code}`)
}

describe('categories', () => {
  it('serves the enabled starter categories in display order', async () => {
    const h = harness()
    const result = await h.services.categories.listCategories()
    expect(result.items.length).toBeGreaterThanOrEqual(12)
    expect(result.items[0]).toMatchObject({ id: 'pcb-design', name: 'PCB Design', enabled: true })
    expect(result.items.map((item) => item.id)).toEqual(
      expect.arrayContaining(['schematic', 'pcb-layout', 'design-review', 'dfm', 'other']),
    )
    const orders = result.items.map((item) => item.sortOrder)
    expect(orders).toEqual([...orders].sort((a, b) => a - b))
    expect(result.items.every((item) => item.enabled)).toBe(true)
  })
})

describe('public catalog', () => {
  async function seeded() {
    const h = harness()
    const alpha = await publish(h, { name: 'alpha-plugin', version: '1.0.0', displayName: 'Alpha Plugin' })
    const beta = await publish(h, {
      name: 'beta-plugin',
      version: '1.0.0',
      displayName: 'Beta Plugin',
      dsh: '>=0.2.0 <0.3.0',
      minManagerVersion: '0.2.0',
    })
    const skill = await publish(h, {
      type: 'skill',
      name: 'pcb-review',
      version: '1.0.0',
      displayName: 'PCB Design Review',
      categoryId: 'design-review',
      submitter: contributor('bob'),
    })
    // Hidden states: pending, rejected, withdrawn.
    const pending = await publish(h, { name: 'gamma-plugin', version: '1.0.0', approve: false })
    const rejected = await publish(h, { name: 'rejected-plugin', version: '1.0.0', approve: false })
    await h.services.review.reject(rejected.submissionId, { reason: 'Not ready yet.' }, reviewer())
    const withdrawn = await publish(h, { name: 'withdrawn-plugin', version: '1.0.0' })
    await h.services.review.withdrawArtifact(withdrawn.artifactId, {}, admin())
    return { h, alpha, beta, skill, pending, rejected, withdrawn }
  }

  it('lists only active artifacts with an approved version', async () => {
    const { h } = await seeded()
    const result = await h.services.catalog.listArtifacts({
      page: 1,
      pageSize: 20,
      type: 'all',
      sort: 'updated',
    })
    expect(result.total).toBe(3)
    expect(result.items.map((item) => item.name).sort()).toEqual(['alpha-plugin', 'beta-plugin', 'pcb-review'])
    expect(result.items.every((item) => item.latestVersion === '1.0.0')).toBe(true)
    expect(result.page).toBe(1)
    expect(result.pageSize).toBe(20)
    expect(result.totalPages).toBe(1)
  })

  it('filters by type, category and keyword', async () => {
    const { h } = await seeded()
    const plugins = await h.services.catalog.listArtifacts({ page: 1, pageSize: 20, type: 'plugin', sort: 'updated' })
    expect(plugins.items.map((item) => item.name).sort()).toEqual(['alpha-plugin', 'beta-plugin'])
    const skills = await h.services.catalog.listArtifacts({ page: 1, pageSize: 20, type: 'skill', sort: 'updated' })
    expect(skills.items.map((item) => item.name)).toEqual(['pcb-review'])
    const byCategory = await h.services.catalog.listArtifacts({
      page: 1,
      pageSize: 20,
      type: 'all',
      category: 'design-review',
      sort: 'updated',
    })
    expect(byCategory.items.map((item) => item.name)).toEqual(['pcb-review'])
    const byQuery = await h.services.catalog.listArtifacts({
      page: 1,
      pageSize: 20,
      type: 'all',
      q: 'beta',
      sort: 'updated',
    })
    expect(byQuery.items.map((item) => item.name)).toEqual(['beta-plugin'])
    // Publisher name is searchable.
    const byPublisher = await h.services.catalog.listArtifacts({
      page: 1,
      pageSize: 20,
      type: 'all',
      q: 'bob',
      sort: 'updated',
    })
    expect(byPublisher.items.map((item) => item.name)).toEqual(['pcb-review'])
  })

  it('paginates and sorts by name', async () => {
    const { h } = await seeded()
    const page1 = await h.services.catalog.listArtifacts({ page: 1, pageSize: 2, type: 'all', sort: 'name' })
    const page2 = await h.services.catalog.listArtifacts({ page: 2, pageSize: 2, type: 'all', sort: 'name' })
    expect(page1.total).toBe(3)
    expect(page1.totalPages).toBe(2)
    expect(page1.items.map((item) => item.name)).toEqual(['alpha-plugin', 'beta-plugin'])
    expect(page2.items.map((item) => item.name)).toEqual(['pcb-review'])
  })

  it('applies optional DSH and manager compatibility filters without rejecting absent requirements', async () => {
    const { h } = await seeded()
    const run = (filters: { dsh?: string; manager?: string }) =>
      h.services.catalog.listArtifacts({ page: 1, pageSize: 20, type: 'all', sort: 'updated', ...filters })

    const dsh3 = await run({ dsh: '0.3.0' })
    // Skills declare no DSH requirement, so they are never filtered out.
    expect(dsh3.items.map((item) => item.name)).toEqual(['pcb-review'])

    const dsh2 = await run({ dsh: '0.2.5' })
    expect(dsh2.items.map((item) => item.name).sort()).toEqual(['alpha-plugin', 'beta-plugin', 'pcb-review'])

    const oldManager = await run({ manager: '0.1.0' })
    expect(oldManager.items.map((item) => item.name).sort()).toEqual(['alpha-plugin', 'pcb-review'])

    const newManager = await run({ manager: '0.2.5' })
    expect(newManager.items.map((item) => item.name).sort()).toEqual(['alpha-plugin', 'beta-plugin', 'pcb-review'])
  })

  it('describes an artifact and its approved versions only', async () => {
    const { h, alpha } = await seeded()
    await publish(h, { name: 'alpha-plugin', version: '1.1.0', releaseNotes: 'Minor update.' })
    const pending = await publish(h, { name: 'alpha-plugin', version: '2.0.0', approve: false })

    const detail = await h.services.catalog.getArtifact(alpha.artifactId)
    expect(detail).toMatchObject({
      id: alpha.artifactId,
      type: 'plugin',
      name: 'alpha-plugin',
      displayName: 'Alpha Plugin',
      status: 'active',
      latestVersion: '1.1.0',
      publisher: { name: 'Alice' },
      license: 'MIT',
    })
    expect(detail.versions.map((version) => version.version)).toEqual(['1.1.0', '1.0.0'])
    expect(detail.versions[0]?.releaseNotes).toBe('Minor update.')
    expect(detail.versions[0]?.size).toBeGreaterThan(0)
    expect(detail.versions[0]?.publishedAt).toMatch(/Z$/)
    expect(detail.createdAt).toMatch(/Z$/)
    expect(detail.updatedAt).toMatch(/Z$/)

    const versions = await h.services.catalog.listArtifactVersions(alpha.artifactId)
    expect(versions).toMatchObject({ id: alpha.artifactId, type: 'plugin', name: 'alpha-plugin' })
    expect(versions.items.map((version) => version.version)).toEqual(['1.1.0', '1.0.0'])

    // The pending 2.0.0 is not installable.
    await expectCode(h.services.catalog.getInstallationMetadata(alpha.artifactId, '2.0.0'), 'not_found')
    expect((await h.repository.getSubmissionBundle(pending.submissionId))?.submission.status).toBe('submitted')
  })

  it('returns installation metadata for an exact approved version', async () => {
    const h = harness()
    const published = await publish(h, { name: 'install-plugin', version: '1.2.0', releaseNotes: 'Notes.' })
    const metadata = await h.services.catalog.getInstallationMetadata(published.artifactId, '1.2.0')
    expect(metadata).toMatchObject({
      id: published.artifactId,
      type: 'plugin',
      name: 'install-plugin',
      displayName: 'Fixture Artifact',
      version: '1.2.0',
      compatibility: { dsh: '^0.2.2-rc.1' },
      market: { schemaVersion: 1, type: 'plugin', name: 'install-plugin', version: '1.2.0' },
    })
    expect(metadata.artifact).toMatchObject({ sha512: expect.stringMatching(/^[a-f0-9]{128}$/), size: expect.any(Number) })
    expect(metadata.manifest).toMatchObject({ name: 'install-plugin', version: '1.2.0' })
    expect(metadata.description).toBeTruthy()
    expect(metadata.publishedAt).toMatch(/Z$/)

    await expectCode(h.services.catalog.getInstallationMetadata(published.artifactId, '9.9.9'), 'not_found')
    await expectCode(h.services.catalog.getInstallationMetadata('art_missing', '1.2.0'), 'not_found')
  })

  it('hides a pending or rejected artifact and a withdrawn artifact or version', async () => {
    const { h, alpha, pending, rejected, withdrawn } = await seeded()
    // Pending and rejected artifacts are unknown to the public catalog.
    const pendingArtifact = await h.repository.getArtifactByTypeName('plugin', 'gamma-plugin')
    expect(pendingArtifact).not.toBeNull()
    await expectCode(h.services.catalog.getArtifact(pendingArtifact!.id), 'not_found')
    await expectCode(h.services.catalog.listArtifactVersions(pendingArtifact!.id), 'not_found')
    const rejectedArtifact = await h.repository.getArtifactByTypeName('plugin', 'rejected-plugin')
    await expectCode(h.services.catalog.getArtifact(rejectedArtifact!.id), 'not_found')
    expect(pending.submissionId).toBeTruthy()

    // Withdrawn artifact disappears from listing, detail and updates.
    await expectCode(h.services.catalog.getArtifact(withdrawn.artifactId), 'not_found')
    const list = await h.services.catalog.listArtifacts({ page: 1, pageSize: 20, type: 'all', sort: 'updated' })
    expect(list.items.map((item) => item.name)).not.toContain('withdrawn-plugin')
    const updates = await h.services.updates.checkArtifactUpdates({
      artifacts: [{ type: 'plugin', name: 'withdrawn-plugin', version: '0.9.0' }],
    })
    expect(updates.updates).toEqual([])

    // Withdrawing the newest version falls back to the previous approved one.
    await publish(h, { name: 'alpha-plugin', version: '1.1.0' })
    const latestBefore = await h.services.catalog.getArtifact(alpha.artifactId)
    expect(latestBefore.latestVersion).toBe('1.1.0')
    await h.services.review.withdrawArtifactVersion(alpha.artifactId, '1.1.0', {}, admin())
    const after = await h.services.catalog.getArtifact(alpha.artifactId)
    expect(after.latestVersion).toBe('1.0.0')
    expect(after.versions.map((version) => version.version)).toEqual(['1.0.0'])
    await expectCode(h.services.catalog.getInstallationMetadata(alpha.artifactId, '1.1.0'), 'not_found')
    // Submitting the withdrawn version again is refused.
    const upload = await h.upload(pluginZip({ name: 'alpha-plugin', version: '1.1.0' }), { actor: 'alice' })
    const err = await expectCode(
      h.services.artifacts.submitArtifactVersion(alpha.artifactId, { uploadId: upload.id, version: '1.1.0', compatibility: {} }, contributor('alice')),
      'conflict',
    )
    expect(err.details?.reason).toBe('version_published')
  })
})

describe('update checking', () => {
  it('returns only newer approved versions of active artifacts, without fetching bytes', async () => {
    const h = harness()
    const published = await publish(h, { name: 'update-plugin', version: '1.0.0' })
    await publish(h, { name: 'update-plugin', version: '1.2.0', releaseNotes: 'Latest notes.' })
    await publish(h, { name: 'update-plugin', version: '2.0.0', approve: false })
    await publish(h, { type: 'skill', name: 'update-skill', version: '0.5.0' })

    const result = await h.services.updates.checkArtifactUpdates({
      artifacts: [
        { type: 'plugin', name: 'update-plugin', version: '1.0.0' },
        { type: 'plugin', name: 'update-plugin', version: '1.0.0' },
        { type: 'skill', name: 'update-skill', version: '0.5.0' },
        { type: 'plugin', name: 'unknown-plugin', version: '1.0.0' },
      ],
    })
    expect(result.updates).toHaveLength(1)
    expect(result.updates[0]).toMatchObject({
      id: published.artifactId,
      type: 'plugin',
      name: 'update-plugin',
      installedVersion: '1.0.0',
      latestVersion: '1.2.0',
      releaseNotes: 'Latest notes.',
      artifact: { sha512: expect.stringMatching(/^[a-f0-9]{128}$/), size: expect.any(Number) },
    })
    expect(result.updates[0]?.publishedAt).toMatch(/Z$/)
  })

  it('refuses more than 500 entries', async () => {
    const h = harness()
    const artifacts = Array.from({ length: 501 }, (_, index) => ({
      type: 'plugin' as const,
      name: `plugin-${index}`,
      version: '1.0.0',
    }))
    await expectCode(h.services.updates.checkArtifactUpdates({ artifacts }), 'invalid_input')
  })

  it('omits equal or newer installed versions', async () => {
    const h = harness()
    await publish(h, { name: 'same-plugin', version: '1.2.0' })
    const same = await h.services.updates.checkArtifactUpdates({
      artifacts: [{ type: 'plugin', name: 'same-plugin', version: '1.2.0' }],
    })
    expect(same.updates).toEqual([])
    const newer = await h.services.updates.checkArtifactUpdates({
      artifacts: [{ type: 'plugin', name: 'same-plugin', version: '1.3.0' }],
    })
    expect(newer.updates).toEqual([])
  })
})
