import { describe, expect, it } from 'vitest'
import { harness, actorFor } from './support/harness'
import { publish, reviewer, contributor } from './support/flow'
import { pluginZip, skillZip, buildZip } from './support/zip'
import type { AppError } from '@/lib/errors'
import type { CreateArtifactSubmissionInput } from '@/contracts'

const alice = contributor('alice')
const bob = contributor('bob')

const inputFor = (
  uploadId: string,
  overrides: Partial<CreateArtifactSubmissionInput> = {},
): CreateArtifactSubmissionInput => ({
  uploadId,
  type: 'plugin',
  name: 'fixture-plugin',
  version: '1.0.0',
  displayName: 'Fixture Plugin',
  shortDescription: 'A fixture plugin for tests.',
  categoryId: 'pcb-design',
  license: 'MIT',
  ...overrides,
  compatibility: overrides.compatibility ?? {},
})

async function expectCode(promise: Promise<unknown>, code: string, extra: Record<string, unknown> = {}): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    const app = error as AppError
    expect(app.code).toBe(code)
    for (const [key, value] of Object.entries(extra)) {
      if (key === 'reason') expect(app.details?.reason).toBe(value)
      else expect((app.details as Record<string, unknown> | undefined)?.[key]).toBe(value)
    }
    return app
  }
  throw new Error(`expected refusal ${code}`)
}

describe('uploads', () => {
  it('stores a valid archive, hashes it and returns an uploadId bound to the caller', async () => {
    const h = harness()
    const bytes = pluginZip({ name: 'fixture-plugin', version: '1.0.0' })
    const upload = await h.upload(bytes, { actor: 'alice', fileName: 'fixture-1.0.0.zip' })
    expect(upload.id).toMatch(/^upl_/)
    expect(upload.fileName).toBe('fixture-1.0.0.zip')
    expect(upload.artifact.size).toBe(bytes.length)
    expect(upload.artifact.sha512).toMatch(/^[a-f0-9]{128}$/)
    const record = await h.repository.getUpload(upload.id)
    expect(record?.ownerId).toBeTruthy()
    expect(record?.submissionId).toBeNull()
  })

  it('accepts skills through the same upload boundary', async () => {
    const h = harness()
    const upload = await h.upload(skillZip({ name: 'pcb-review', version: '1.0.0' }), { actor: 'alice' })
    const submission = await h.services.artifacts.createArtifactSubmission(
      inputFor(upload.id, { type: 'skill', name: 'pcb-review', categoryId: 'design-review' }),
      alice,
    )
    expect(submission.type).toBe('skill')
    expect(submission.status).toBe('submitted')
  })

  it('refuses non-ZIP content and oversized uploads at the upload boundary', async () => {
    const h = harness({ UPLOAD_MAX_BYTES: '200' })
    await expectCode(h.upload(Buffer.from('not a zip'), { actor: 'alice' }), 'unsupported_artifact')
    const big = pluginZip({ name: 'fixture-plugin', version: '1.0.0', extra: { 'big.txt': 'x'.repeat(400) } })
    await expectCode(h.upload(big, { actor: 'alice' }), 'invalid_input')
  })

  it('requires authentication', async () => {
    const h = harness()
    const request = h.uploadRequest(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: undefined })
    await expectCode(h.services.uploads.create(request, null), 'unauthorized')
  })
})

describe('creating submissions', () => {
  it('creates an artifact draft, a pending version and a submitted submission in one step', async () => {
    const h = harness()
    const bytes = pluginZip({ name: 'fixture-plugin', version: '1.0.0' })
    const upload = await h.upload(bytes, { actor: 'alice' })
    const submission = await h.services.artifacts.createArtifactSubmission(
      inputFor(upload.id, { releaseNotes: 'First release.', compatibility: { minManagerVersion: '0.2.0' } }),
      alice,
    )
    expect(submission).toMatchObject({
      status: 'submitted',
      type: 'plugin',
      name: 'fixture-plugin',
      version: '1.0.0',
      uploadId: upload.id,
      releaseNotes: 'First release.',
      publishedAt: null,
      rejectionReason: null,
      reviews: [],
    })
    expect(submission.artifact).toEqual({ url: upload.artifact.url, sha512: upload.artifact.sha512, size: bytes.length })

    const artifact = await h.repository.getArtifactByTypeName('plugin', 'fixture-plugin')
    expect(artifact?.latestPublishedVersion).toBeNull()
    const version = await h.repository.getVersion(artifact!.id, '1.0.0')
    expect(version?.status).toBe('pending')
    // The artifact's own engines.dsh becomes the default compatibility.
    expect(version?.compatibility).toEqual({ dsh: '^0.2.2-rc.1', minManagerVersion: '0.2.0' })
    expect((await h.repository.getUpload(upload.id))?.submissionId).toBe(submission.id)
    // Nothing pending is public.
    await expectCode(h.services.catalog.getArtifact(artifact!.id), 'not_found')
  })

  it('derives compatibility from the archive when the client omits it', async () => {
    const h = harness()
    const upload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'alice' })
    const submission = await h.services.artifacts.createArtifactSubmission(inputFor(upload.id), alice)
    const artifact = await h.repository.getArtifactByTypeName('plugin', 'fixture-plugin')
    const version = await h.repository.getVersion(artifact!.id, submission.version)
    expect(version?.compatibility.dsh).toBe('^0.2.2-rc.1')
  })

  it('refuses a client manifest claim that disagrees with the archive', async () => {
    const h = harness()
    const upload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.createArtifactSubmission(
        inputFor(upload.id, { manifest: { name: 'fixture-plugin', version: '9.9.9' } }),
        alice,
      ),
      'unsupported_artifact',
    )
    // No rows survive the refusal.
    expect(await h.repository.getArtifactByTypeName('plugin', 'fixture-plugin')).toBeNull()
  })

  it('refuses a submitted identity that disagrees with the archive', async () => {
    const h = harness()
    const upload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.createArtifactSubmission(inputFor(upload.id, { name: 'other-plugin' }), alice),
      'unsupported_artifact',
    )
    await expectCode(
      h.services.artifacts.createArtifactSubmission(inputFor(upload.id, { type: 'skill' }), alice),
      'unsupported_artifact',
    )
    await expectCode(
      h.services.artifacts.createArtifactSubmission(inputFor(upload.id, { version: '1.0.1' }), alice),
      'unsupported_artifact',
    )
  })

  it('refuses another user’s upload and a reused upload', async () => {
    const h = harness()
    const upload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'alice' })
    await expectCode(h.services.artifacts.createArtifactSubmission(inputFor(upload.id), bob), 'forbidden')
    await h.services.artifacts.createArtifactSubmission(inputFor(upload.id), alice)
    await expectCode(
      h.services.artifacts.createArtifactSubmission(inputFor(upload.id, { version: '1.0.1' }), alice),
      'conflict',
    )
    expect((await h.repository.listSubmissions({ skip: 0, take: 10 })).total).toBe(1)
  })

  it('refuses an unknown upload, unknown category and Other without a license name', async () => {
    const h = harness()
    await expectCode(h.services.artifacts.createArtifactSubmission(inputFor('upl_missing'), alice), 'not_found')
    const upload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.createArtifactSubmission(inputFor(upload.id, { categoryId: 'no-such-category' }), alice),
      'invalid_input',
    )
    await expectCode(
      h.services.artifacts.createArtifactSubmission(inputFor(upload.id, { license: 'Other' }), alice),
      'invalid_input',
    )
    expect((await h.repository.getUpload(upload.id))?.submissionId).toBeNull()
  })

  it('reserves (type, name) for a pending initial submission', async () => {
    const h = harness()
    const aliceUpload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'alice' })
    await h.services.artifacts.createArtifactSubmission(inputFor(aliceUpload.id), alice)

    const bobUpload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'bob' })
    await expectCode(
      h.services.artifacts.createArtifactSubmission(inputFor(bobUpload.id), bob),
      'conflict',
      { reason: 'artifact_name_reserved' },
    )
    // The same name is a different identity for another type.
    const bobSkill = await h.upload(skillZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'bob' })
    const skill = await h.services.artifacts.createArtifactSubmission(
      inputFor(bobSkill.id, { type: 'skill', name: 'fixture-plugin' }),
      bob,
    )
    expect(skill.type).toBe('skill')
  })

  it('releases an expired abandoned reservation to a competing claim', async () => {
    const h = harness()
    const aliceUpload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'alice' })
    await h.services.artifacts.createArtifactSubmission(inputFor(aliceUpload.id), alice)
    const artifact = await h.repository.getArtifactByTypeName('plugin', 'fixture-plugin')
    // Age the draft past the 7-day reservation TTL.
    const state = h.repository.__state as { artifacts: { id: string; createdAt: Date }[] }
    const row = state.artifacts.find((candidate) => candidate.id === artifact!.id)!
    row.createdAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)

    const bobUpload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'bob' })
    const submission = await h.services.artifacts.createArtifactSubmission(inputFor(bobUpload.id), bob)
    expect(submission.status).toBe('submitted')
    const claimed = await h.repository.getArtifactByTypeName('plugin', 'fixture-plugin')
    expect(claimed?.id).not.toBe(artifact!.id)
  })

  it('binds a published identity permanently to its owner (403 for another user)', async () => {
    const h = harness()
    await publish(h, { name: 'fixture-plugin', version: '1.0.0' })

    const bobUpload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'bob' })
    await expectCode(
      h.services.artifacts.createArtifactSubmission(inputFor(bobUpload.id), bob),
      'forbidden',
    )
  })
})

describe('submitting new versions', () => {
  it('requires the owner, a strictly greater version and a fresh upload', async () => {
    const h = harness()
    const published = await publish(h, { name: 'fixture-plugin', version: '1.2.0' })

    // Owner-controlled: the same upload cannot be reused.
    await expectCode(
      h.services.artifacts.submitArtifactVersion(published.artifactId, { uploadId: published.uploadId, version: '1.3.0', compatibility: {} }, alice),
      'conflict',
    )

    const v130 = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.3.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.submitArtifactVersion(published.artifactId, { uploadId: v130.id, version: '1.3.0', compatibility: {} }, bob),
      'forbidden',
    )

    // Existing published version cannot be submitted again.
    const again = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.2.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.submitArtifactVersion(published.artifactId, { uploadId: again.id, version: '1.2.0', compatibility: {} }, alice),
      'conflict',
      { reason: 'version_published' },
    )

    // A lower or equal version is refused before verification.
    const lower = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.1.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.submitArtifactVersion(published.artifactId, { uploadId: lower.id, version: '1.1.0', compatibility: {} }, alice),
      'conflict',
      { reason: 'version_not_greater' },
    )

    const submission = await h.services.artifacts.submitArtifactVersion(
      published.artifactId,
      { uploadId: v130.id, version: '1.3.0', compatibility: {}, releaseNotes: 'New features.' },
      alice,
    )
    expect(submission.status).toBe('submitted')
    expect(submission.version).toBe('1.3.0')

    // A pending version for 1.3.0 blocks another attempt.
    const dup = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.3.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.submitArtifactVersion(published.artifactId, { uploadId: dup.id, version: '1.3.0', compatibility: {} }, alice),
      'conflict',
      { reason: 'version_pending' },
    )

    // Until approved, the catalog still serves 1.2.0 as the latest.
    const detail = await h.services.catalog.getArtifact(published.artifactId)
    expect(detail.latestVersion).toBe('1.2.0')
    expect(detail.versions.map((item) => item.version)).toEqual(['1.2.0'])

    await h.services.review.approve(submission.id, {}, reviewer())
    const updated = await h.services.catalog.getArtifact(published.artifactId)
    expect(updated.latestVersion).toBe('1.3.0')
    expect(updated.versions.map((item) => item.version)).toEqual(['1.3.0', '1.2.0'])
  })

  it('lets an owner create a new version through POST /artifacts on the existing identity', async () => {
    const h = harness()
    await publish(h, { name: 'fixture-plugin', version: '1.0.0' })
    const upload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '2.0.0' }), { actor: 'alice' })
    const submission = await h.services.artifacts.createArtifactSubmission(
      inputFor(upload.id, { version: '2.0.0', displayName: 'Updated Name' }),
      alice,
    )
    expect(submission.status).toBe('submitted')
    expect(submission.version).toBe('2.0.0')
  })
})

describe('resubmission', () => {
  it('replaces bytes of a rejected submission, keeps id and history, and returns it to review', async () => {
    const h = harness()
    const published = await publish(h, { name: 'fixture-plugin', version: '1.0.0', approve: false })
    const rejected = await h.services.review.reject(
      published.submissionId,
      { reason: 'Missing usage instructions in README.' },
      reviewer(),
    )
    expect(rejected.status).toBe('rejected')
    expect(rejected.rejectionReason).toBe('Missing usage instructions in README.')

    const fresh = await h.upload(
      pluginZip({ name: 'fixture-plugin', version: '1.0.0', extra: { 'README.md': 'Usage…' } }),
      { actor: 'alice' },
    )
    const resubmitted = await h.services.artifacts.resubmitRejectedSubmission(
      published.submissionId,
      { uploadId: fresh.id },
      alice,
    )
    expect(resubmitted.id).toBe(published.submissionId)
    expect(resubmitted.status).toBe('submitted')
    expect(resubmitted.uploadId).toBe(fresh.id)
    expect(resubmitted.rejectionReason).toBeNull()
    expect(resubmitted.reviews).toHaveLength(1)
    expect(resubmitted.reviews[0]).toMatchObject({ decision: 'reject', comment: 'Missing usage instructions in README.' })
    expect(resubmitted.artifact.sha512).toBe(fresh.artifact.sha512)

    // Absent release notes keep the existing ones.
    const withNotes = await publish(h, { name: 'notes-plugin', version: '1.0.0', releaseNotes: 'Keep me.', approve: false })
    await h.services.review.reject(withNotes.submissionId, { reason: 'Please fix.' }, reviewer())
    const second = await h.upload(pluginZip({ name: 'notes-plugin', version: '1.0.0' }), { actor: 'alice' })
    const kept = await h.services.artifacts.resubmitRejectedSubmission(withNotes.submissionId, { uploadId: second.id }, alice)
    expect(kept.releaseNotes).toBe('Keep me.')
    // Explicit empty string clears them.
    await h.services.review.reject(withNotes.submissionId, { reason: 'Again.' }, reviewer())
    const third = await h.upload(pluginZip({ name: 'notes-plugin', version: '1.0.0' }), { actor: 'alice' })
    const cleared = await h.services.artifacts.resubmitRejectedSubmission(
      withNotes.submissionId,
      { uploadId: third.id, releaseNotes: '' },
      alice,
    )
    expect(cleared.releaseNotes).toBeNull()
  })

  it('refuses resubmission unless the submission is rejected, owned, and identity-consistent', async () => {
    const h = harness()
    const published = await publish(h, { name: 'fixture-plugin', version: '1.0.0', approve: false })
    const fresh = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'alice' })

    // Still submitted: not rejected.
    await expectCode(
      h.services.artifacts.resubmitRejectedSubmission(published.submissionId, { uploadId: fresh.id }, alice),
      'conflict',
      { reason: 'submission_not_rejected' },
    )

    await h.services.review.reject(published.submissionId, { reason: 'Fix it.' }, reviewer())
    // Another user cannot resubmit.
    const bobUpload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'bob' })
    await expectCode(
      h.services.artifacts.resubmitRejectedSubmission(published.submissionId, { uploadId: bobUpload.id }, bob),
      'forbidden',
    )
    // A different archive identity is refused.
    const wrong = await h.upload(pluginZip({ name: 'other-plugin', version: '1.0.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.resubmitRejectedSubmission(published.submissionId, { uploadId: wrong.id }, alice),
      'unsupported_artifact',
    )
    await h.services.artifacts.resubmitRejectedSubmission(published.submissionId, { uploadId: fresh.id }, alice)
    // Rejection again and another resubmit still preserves the original id.
    await h.services.review.reject(published.submissionId, { reason: 'Still missing.' }, reviewer())
    const second = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'alice' })
    const resubmitted = await h.services.artifacts.resubmitRejectedSubmission(
      published.submissionId,
      { uploadId: second.id },
      alice,
    )
    expect(resubmitted.id).toBe(published.submissionId)
    expect(resubmitted.reviews.map((review) => review.decision)).toEqual(['reject', 'reject'])
  })
})

describe('metadata editing', () => {
  it('lets the owner patch descriptive metadata without creating a version', async () => {
    const h = harness()
    const published = await publish(h, { name: 'fixture-plugin', version: '1.0.0' })
    const detail = await h.services.artifacts.updateArtifactMetadata(
      published.artifactId,
      {
        shortDescription: 'Updated summary.',
        longDescription: '## Long\n\nDetails.',
        categoryId: 'dfm',
        license: 'Apache-2.0',
        repositoryUrl: 'https://example.com/repo',
      },
      alice,
    )
    expect(detail.shortDescription).toBe('Updated summary.')
    expect(detail.longDescription).toBe('## Long\n\nDetails.')
    expect(detail.categoryId).toBe('dfm')
    expect(detail.license).toBe('Apache-2.0')
    expect(detail.repositoryUrl).toBe('https://example.com/repo')
    expect(detail.versions).toHaveLength(1)
    expect(detail.latestVersion).toBe('1.0.0')

    const versions = await h.repository.listVersions(published.artifactId)
    expect(versions).toHaveLength(1)

    const after = await h.services.artifacts.updateArtifactMetadata(published.artifactId, { longDescription: null }, alice)
    expect(after.longDescription).toBeNull()
  })

  it('refuses non-owner edits and invalid category/license combinations', async () => {
    const h = harness()
    const published = await publish(h, { name: 'fixture-plugin', version: '1.0.0' })
    await expectCode(
      h.services.artifacts.updateArtifactMetadata(published.artifactId, { shortDescription: 'Mine now.' }, bob),
      'forbidden',
    )
    await expectCode(
      h.services.artifacts.updateArtifactMetadata(published.artifactId, { categoryId: 'nope' }, alice),
      'invalid_input',
    )
    await expectCode(
      h.services.artifacts.updateArtifactMetadata(published.artifactId, { license: 'Other' }, alice),
      'invalid_input',
    )
    const other = await h.services.artifacts.updateArtifactMetadata(
      published.artifactId,
      { license: 'Other', licenseName: 'Custom License' },
      alice,
    )
    expect(other.license).toBe('Other')
    expect(other.licenseName).toBe('Custom License')
  })
})

describe('my artifacts and submissions', () => {
  it('lists only the caller’s own artifacts and submissions', async () => {
    const h = harness()
    await publish(h, { name: 'alice-plugin', version: '1.0.0', submitter: alice })
    await publish(h, { name: 'bob-plugin', version: '1.0.0', submitter: bob })

    const aliceArtifacts = await h.services.artifacts.getMyArtifacts(alice)
    expect(aliceArtifacts.items.map((item) => item.name)).toEqual(['alice-plugin'])
    expect(aliceArtifacts.items[0]?.latestVersion).toBe('1.0.0')

    const aliceSubmissions = await h.services.artifacts.getMySubmissions(
      { page: 1, pageSize: 20 },
      alice,
    )
    expect(aliceSubmissions.items).toHaveLength(1)
    expect(aliceSubmissions.items[0]?.name).toBe('alice-plugin')
    expect(aliceSubmissions.total).toBe(1)

    const bobSubmissionId = (await h.repository.listSubmissions({ submitterId: (await h.repository.upsertUser({ externalId: 'bob', displayName: 'Bob' })).id, skip: 0, take: 10 })).items[0]!.submission.id
    // Another contributor's submission looks missing.
    await expectCode(h.services.artifacts.getMySubmission(bobSubmissionId, alice), 'not_found')
    // A reviewer may read any submission.
    const asReviewer = await h.services.artifacts.getMySubmission(bobSubmissionId, reviewer())
    expect(asReviewer.name).toBe('bob-plugin')
    // Filters work.
    await expectCode(
      h.services.artifacts.getMyArtifacts(null),
      'unauthorized',
    )
  })

  it('filters the caller’s submissions by status', async () => {
    const h = harness()
    const pending = await publish(h, { name: 'fixture-plugin', version: '1.0.0', approve: false })
    await h.services.review.reject(pending.submissionId, { reason: 'Needs work.' }, reviewer())
    const approved = await publish(h, { name: 'other-plugin', version: '1.0.0' })
    expect(approved.submissionId).not.toBe(pending.submissionId)

    const rejectedList = await h.services.artifacts.getMySubmissions({ page: 1, pageSize: 20, status: 'rejected' }, alice)
    expect(rejectedList.items.map((item) => item.id)).toEqual([pending.submissionId])
    const approvedList = await h.services.artifacts.getMySubmissions({ page: 1, pageSize: 20, status: 'approved' }, alice)
    expect(approvedList.items.map((item) => item.id)).toEqual([approved.submissionId])
  })
})

describe('unexpected archive inputs', () => {
  it('refuses an empty archive and a traversal archive at upload', async () => {
    const h = harness()
    await expectCode(h.upload(buildZip([]), { actor: 'alice' }), 'unsupported_artifact')
    const traversal = buildZip([
      { name: 'huaqiu-market.json', data: JSON.stringify({ schemaVersion: 1, type: 'plugin', name: 'x', version: '1.0.0' }) },
      { name: '../evil.txt', data: 'x' },
    ])
    await expectCode(h.upload(traversal, { actor: 'alice' }), 'unsupported_artifact')
  })

  it('rejects requests from an actor with no persisted user row until one exists (creates on demand)', async () => {
    const h = harness()
    const upload = await h.upload(pluginZip({ name: 'fixture-plugin', version: '1.0.0' }), { actor: 'carol' })
    const submission = await h.services.artifacts.createArtifactSubmission(inputFor(upload.id), actorFor('carol'))
    expect(submission.status).toBe('submitted')
  })
})
