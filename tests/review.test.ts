import { describe, expect, it } from 'vitest'
import { harness, actorFor } from './support/harness'
import { publish, reviewer, admin, contributor } from './support/flow'
import { pluginZip, skillZip } from './support/zip'
import type { AppError } from '@/lib/errors'

const alice = contributor('alice')
const bob = contributor('bob')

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

describe('review queue authorization', () => {
  it('lets reviewers and admins read the queue and detail, and refuses contributors', async () => {
    const h = harness()
    const published = await publish(h, { name: 'queue-plugin', version: '1.0.0', approve: false })

    const queue = await h.services.review.queue({ page: 1, pageSize: 20 }, reviewer())
    expect(queue.total).toBe(1)
    expect(queue.items[0]).toMatchObject({ id: published.submissionId, status: 'submitted', type: 'plugin', name: 'queue-plugin' })
    const asAdmin = await h.services.review.queue({ page: 1, pageSize: 20, type: 'plugin' }, admin())
    expect(asAdmin.items).toHaveLength(1)
    const wrongType = await h.services.review.queue({ page: 1, pageSize: 20, type: 'skill' }, reviewer())
    expect(wrongType.items).toHaveLength(0)

    await expectCode(h.services.review.queue({ page: 1, pageSize: 20 }, alice), 'forbidden')
    await expectCode(h.services.review.queue({ page: 1, pageSize: 20 }, null), 'unauthorized')
    await expectCode(h.services.review.getSubmission(published.submissionId, alice), 'forbidden')
    const detail = await h.services.review.getSubmission(published.submissionId, reviewer())
    expect(detail.reviews).toEqual([])
    await expectCode(h.services.review.getSubmission('sub_missing', reviewer()), 'not_found')
  })
})

describe('approval', () => {
  it('publishes the version and records the review, audit and artifact pointer in one decision', async () => {
    const h = harness()
    const pending = await publish(h, { name: 'approve-plugin', version: '1.0.0', approve: false })

    const approved = await h.services.review.approve(pending.submissionId, { comment: 'Looks good.' }, reviewer())
    expect(approved.status).toBe('approved')
    expect(approved.publishedAt).not.toBeNull()
    expect(approved.reviews).toEqual([
      expect.objectContaining({ decision: 'approve', comment: 'Looks good.', reviewer: 'Reviewer' }),
    ])

    const artifact = await h.repository.getArtifactById(pending.artifactId)
    expect(artifact?.latestPublishedVersion).toBe('1.0.0')
    const bundle = await h.repository.getSubmissionBundle(pending.submissionId)
    expect(bundle?.version.status).toBe('approved')
    expect(bundle?.version.publishedAt).not.toBeNull()

    const audit = await h.repository.listAudit({ targetType: 'submission', targetId: pending.submissionId })
    expect(audit.map((event) => event.action)).toEqual(['submission.created', 'submission.approved'])
    expect(audit[1]?.actorId).toBeTruthy()

    // The catalog now serves it.
    const detail = await h.services.catalog.getArtifact(pending.artifactId)
    expect(detail.latestVersion).toBe('1.0.0')
  })

  it('refuses to approve twice, reject a published version, or approve a rejected submission', async () => {
    const h = harness()
    const a = await publish(h, { name: 'twice-plugin', version: '1.0.0', approve: false })
    await h.services.review.approve(a.submissionId, {}, reviewer())
    const twice = await expectCode(h.services.review.approve(a.submissionId, {}, reviewer()), 'conflict')
    expect(twice.details?.reason).toBe('version_published')
    await expectCode(
      h.services.review.reject(a.submissionId, { reason: 'Changed my mind.' }, reviewer()),
      'conflict',
      { reason: 'version_published' },
    )

    const b = await publish(h, { name: 'reject-plugin', version: '1.0.0', approve: false })
    await h.services.review.reject(b.submissionId, { reason: 'Needs documentation.' }, reviewer())
    await expectCode(h.services.review.approve(b.submissionId, {}, reviewer()), 'conflict')
    // Nothing was published by the refusal.
    await expectCode(h.services.catalog.getArtifact(b.artifactId), 'not_found')
  })

  it('requires the reviewer role', async () => {
    const h = harness()
    const pending = await publish(h, { name: 'role-plugin', version: '1.0.0', approve: false })
    await expectCode(h.services.review.approve(pending.submissionId, {}, alice), 'forbidden')
    await expectCode(h.services.review.approve(pending.submissionId, {}, null), 'unauthorized')
    await expectCode(h.services.review.reject(pending.submissionId, { reason: 'No.' }, alice), 'forbidden')
  })
})

describe('rejection', () => {
  it('records the reason, keeps the version unpublished and allows resubmission later', async () => {
    const h = harness()
    const pending = await publish(h, { name: 'reject-me', version: '1.0.0', approve: false })
    const rejected = await h.services.review.reject(
      pending.submissionId,
      { reason: 'Missing usage instructions in README.' },
      reviewer(),
    )
    expect(rejected.status).toBe('rejected')
    expect(rejected.publishedAt).toBeNull()
    expect(rejected.rejectionReason).toBe('Missing usage instructions in README.')
    expect(rejected.reviews).toHaveLength(1)
    const bundle = await h.repository.getSubmissionBundle(pending.submissionId)
    expect(bundle?.version.status).toBe('rejected')
    expect(bundle?.version.publishedAt).toBeNull()
    const artifact = await h.repository.getArtifactById(pending.artifactId)
    expect(artifact?.latestPublishedVersion).toBeNull()
    await expectCode(h.services.catalog.getArtifact(pending.artifactId), 'not_found')

    // A rejected submission cannot be rejected again.
    await expectCode(
      h.services.review.reject(pending.submissionId, { reason: 'Again and again.' }, reviewer()),
      'conflict',
    )
  })

  it('enforces a 3–4,000 character reason at the schema and service layers', async () => {
    const h = harness()
    const pending = await publish(h, { name: 'reason-plugin', version: '1.0.0', approve: false })
    await expectCode(h.services.review.reject(pending.submissionId, { reason: '  ' }, reviewer()), 'invalid_input')
    await expectCode(
      h.services.review.reject(pending.submissionId, { reason: 'x'.repeat(4001) }, reviewer()),
      'invalid_input',
    )
  })
})

describe('withdrawal and reservation release', () => {
  it('lets an admin withdraw an artifact (non-destructively) and refuses non-admins', async () => {
    const h = harness()
    const published = await publish(h, { name: 'withdraw-me', version: '1.0.0' })
    await expectCode(h.services.review.withdrawArtifact(published.artifactId, {}, reviewer()), 'forbidden')
    await expectCode(h.services.review.withdrawArtifact(published.artifactId, {}, alice), 'forbidden')

    const result = await h.services.review.withdrawArtifact(published.artifactId, { reason: 'License issue.' }, admin())
    expect(result).toEqual({ id: published.artifactId, type: 'plugin', name: 'withdraw-me', status: 'withdrawn' })

    // Rows are retained.
    const artifact = await h.repository.getArtifactById(published.artifactId)
    expect(artifact?.status).toBe('withdrawn')
    expect(await h.repository.getVersion(published.artifactId, '1.0.0')).not.toBeNull()
    const bundle = await h.repository.getSubmissionBundle(published.submissionId)
    expect(bundle?.submission.status).toBe('withdrawn')
    expect(bundle?.reviews.map((review) => review.decision)).toContain('withdraw')

    // The admin queue's withdrawn filter lists the withdrawn submission.
    const queue = await h.services.review.queue({ page: 1, pageSize: 20, status: 'withdrawn' }, admin())
    expect(queue.items.map((item) => item.id)).toContain(published.submissionId)
    expect(queue.items[0]?.status).toBe('withdrawn')

    // A withdrawn submission cannot be resubmitted, even after a rejection.
    await expectCode(
      h.services.artifacts.resubmitRejectedSubmission(
        published.submissionId,
        { uploadId: (await h.upload(pluginZip({ name: 'withdraw-me', version: '1.0.0' }), { actor: 'alice' })).id },
        alice,
      ),
      'conflict',
      { reason: 'artifact_withdrawn' },
    )

    await expectCode(h.services.catalog.getArtifact(published.artifactId), 'not_found')
    await expectCode(h.services.review.withdrawArtifact(published.artifactId, {}, admin()), 'conflict', {
      reason: 'artifact_withdrawn',
    })
    // No new versions may be submitted to a withdrawn artifact.
    const upload = await h.upload(pluginZip({ name: 'withdraw-me', version: '1.1.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.submitArtifactVersion(published.artifactId, { uploadId: upload.id, version: '1.1.0', compatibility: {} }, alice),
      'conflict',
      { reason: 'artifact_withdrawn' },
    )
  })

  it('withdraws a single published version and recomputes the latest pointer', async () => {
    const h = harness()
    const published = await publish(h, { name: 'multi-plugin', version: '1.0.0' })
    await publish(h, { name: 'multi-plugin', version: '1.1.0' })
    await expectCode(
      h.services.review.withdrawArtifactVersion(published.artifactId, '1.1.0', {}, reviewer()),
      'forbidden',
    )
    const result = await h.services.review.withdrawArtifactVersion(published.artifactId, '1.1.0', { reason: 'Regression.' }, admin())
    expect(result).toMatchObject({ id: published.artifactId, type: 'plugin', name: 'multi-plugin', version: '1.1.0', status: 'withdrawn' })

    const artifact = await h.repository.getArtifactById(published.artifactId)
    expect(artifact?.latestPublishedVersion).toBe('1.0.0')
    const detail = await h.services.catalog.getArtifact(published.artifactId)
    expect(detail.versions.map((version) => version.version)).toEqual(['1.0.0'])
    // The withdrawn version's submission is marked withdrawn and listed by the queue filter.
    const versionRow = await h.repository.getVersion(published.artifactId, '1.1.0')
    const withdrawnSubmission = await h.repository.getSubmissionBundle(
      (await h.repository.listSubmissionsByArtifact(published.artifactId)).find(
        (submission) => submission.versionId === versionRow?.id,
      )!.id,
    )
    expect(withdrawnSubmission?.submission.status).toBe('withdrawn')
    const withdrawnQueue = await h.services.review.queue({ page: 1, pageSize: 20, status: 'withdrawn' }, admin())
    expect(withdrawnQueue.items.some((item) => item.version === '1.1.0')).toBe(true)

    await expectCode(
      h.services.review.withdrawArtifactVersion(published.artifactId, '9.9.9', {}, admin()),
      'not_found',
    )
    // Withdrawing the last published version hides the artifact from the catalog
    // and withdraws the artifact itself so no new version can be submitted.
    await h.services.review.withdrawArtifactVersion(published.artifactId, '1.0.0', {}, admin())
    await expectCode(h.services.catalog.getArtifact(published.artifactId), 'not_found')
    const withdrawnArtifact = await h.repository.getArtifactById(published.artifactId)
    expect(withdrawnArtifact?.status).toBe('withdrawn')
    const nextUpload = await h.upload(pluginZip({ name: 'multi-plugin', version: '2.0.0' }), { actor: 'alice' })
    await expectCode(
      h.services.artifacts.submitArtifactVersion(
        published.artifactId,
        { uploadId: nextUpload.id, version: '2.0.0', compatibility: {} },
        alice,
      ),
      'conflict',
      { reason: 'artifact_withdrawn' },
    )
    // Re-withdrawing the same version conflicts.
    await expectCode(
      h.services.review.withdrawArtifactVersion(published.artifactId, '1.0.0', {}, admin()),
      'conflict',
    )
  })

  it('releases an unpublished name reservation for an admin and refuses once published', async () => {
    const h = harness()
    const pending = await publish(h, { name: 'reserved-name', version: '1.0.0', approve: false })
    await expectCode(
      h.services.review.releaseReservation('plugin', 'reserved-name', reviewer()),
      'forbidden',
    )
    const released = await h.services.review.releaseReservation('plugin', 'reserved-name', admin())
    expect(released).toEqual({ type: 'plugin', name: 'reserved-name', status: 'released' })
    expect(await h.repository.getArtifactById(pending.artifactId)).toBeNull()
    expect(await h.repository.getSubmissionBundle(pending.submissionId)).toBeNull()

    // After release, another publisher can claim the name.
    const bobUpload = await h.upload(pluginZip({ name: 'reserved-name', version: '1.0.0' }), { actor: 'bob' })
    const claimed = await h.services.artifacts.createArtifactSubmission(
      {
        uploadId: bobUpload.id,
        type: 'plugin',
        name: 'reserved-name',
        version: '1.0.0',
        displayName: 'Claimed',
        shortDescription: 'Now owned by bob.',
        categoryId: 'pcb-design',
        license: 'MIT',
        compatibility: {},
      },
      bob,
    )
    expect(claimed.name).toBe('reserved-name')

    // A published identity can never be released.
    await publish(h, { name: 'published-name', version: '1.0.0' })
    await expectCode(
      h.services.review.releaseReservation('plugin', 'published-name', admin()),
      'conflict',
    )
    await expectCode(
      h.services.review.releaseReservation('plugin', 'never-existed', admin()),
      'not_found',
    )
  })

  it('allows an admin to submit a version of another owner’s artifact', async () => {
    const h = harness()
    const published = await publish(h, { name: 'admin-edit', version: '1.0.0' })
    const upload = await h.upload(pluginZip({ name: 'admin-edit', version: '1.1.0' }), { actor: 'admin' })
    const submission = await h.services.artifacts.submitArtifactVersion(
      published.artifactId,
      { uploadId: upload.id, version: '1.1.0', compatibility: {} },
      admin(),
    )
    expect(submission.status).toBe('submitted')
    const edited = await h.services.artifacts.updateArtifactMetadata(
      published.artifactId,
      { shortDescription: 'Admin edit.' },
      admin(),
    )
    expect(edited.shortDescription).toBe('Admin edit.')
  })
})

describe('administrator artifact download', () => {
  it('serves the exact verified bytes to reviewers and rejects tampering', async () => {
    const h = harness()
    const published = await publish(h, { name: 'download-plugin', version: '1.0.0', approve: false })

    await expectCode(h.services.download.submissionArtifact(published.submissionId, alice), 'forbidden')
    await expectCode(h.services.download.submissionArtifact(published.submissionId, null), 'unauthorized')
    const download = await h.services.download.submissionArtifact(published.submissionId, reviewer())
    expect(download.bytes.equals(published.bytes)).toBe(true)
    expect(download.fileName).toBe('download-plugin-1.0.0.zip')
    expect(download.sha512).toMatch(/^[a-f0-9]{128}$/)

    // Tamper with the stored bytes: the download must refuse.
    h.storage.bytes.set(
      [...h.storage.bytes.keys()].find((key) => key === published.uploadId)!,
      Buffer.from('tampered'),
    )
    await expectCode(h.services.download.submissionArtifact(published.submissionId, reviewer()), 'conflict')
    await expectCode(h.services.download.submissionArtifact('sub_missing', reviewer()), 'not_found')
  })

  it('supports skill submissions through review and download', async () => {
    const h = harness()
    const published = await publish(h, {
      type: 'skill',
      name: 'download-skill',
      version: '1.0.0',
      approve: false,
    })
    const download = await h.services.download.submissionArtifact(published.submissionId, admin())
    expect(download.fileName).toBe('download-skill-1.0.0.zip')
    expect(download.bytes.equals(skillZip({ name: 'download-skill', version: '1.0.0' }))).toBe(true)
    const approved = await h.services.review.approve(published.submissionId, {}, admin())
    expect(approved.status).toBe('approved')
    const detail = await h.services.catalog.getArtifact(published.artifactId)
    expect(detail.type).toBe('skill')
  })
})
