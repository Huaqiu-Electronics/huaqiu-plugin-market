import { describe, expect, it } from 'vitest'
import { harness, submissionBody } from './support/harness'
import { admin, contributor, reviewer } from './support/flow'
import { pluginZip } from './support/zip'
import { sha512Of } from '@/modules/distribution/artifact'

async function pending(h: ReturnType<typeof harness>, name = '@fixture/review') {
  const bytes = pluginZip({ name, version: '1.0.0' })
  const url = `https://www.eda.cn/${name.replace(/[^a-z0-9]/gi, '-')}.zip`
  h.serve(url, bytes)
  return h.services.submissions.create(
    submissionBody({ name, version: '1.0.0', artifact: { url, sha512: sha512Of(bytes), size: bytes.length } }),
    contributor(),
  )
}

describe('review authorization', () => {
  it('refuses a contributor decision', async () => {
    const h = harness()
    const submission = await pending(h)
    await expect(h.services.review.approve(submission.id, {}, contributor())).rejects.toThrow(/reviewer role/i)
    await expect(
      h.services.review.reject(submission.id, { reason: 'nope' }, contributor()),
    ).rejects.toThrow(/reviewer role/i)
  })

  it('refuses an anonymous queue read', async () => {
    const h = harness()
    await expect(h.services.review.queue({ page: 1, pageSize: 20 }, null)).rejects.toThrow(/authentication/i)
  })

  it('refuses withdrawal by a reviewer who is not an administrator', async () => {
    const h = harness()
    const submission = await pending(h)
    await h.services.review.approve(submission.id, {}, reviewer())
    await expect(
      h.services.review.withdrawPlugin('@fixture/review', {}, reviewer()),
    ).rejects.toThrow(/admin role/i)
  })
})

describe('approval', () => {
  it('publishes the version and records the decision', async () => {
    const h = harness()
    const submission = await pending(h)
    const approved = await h.services.review.approve(submission.id, { comment: 'looks good' }, reviewer())

    expect(approved.status).toBe('approved')
    expect(approved.publishedAt).not.toBeNull()
    expect(approved.reviews).toHaveLength(1)
    expect(approved.reviews[0]).toMatchObject({ decision: 'approve', comment: 'looks good', reviewer: 'Reviewer' })

    const metadata = await h.services.catalog.getInstallationMetadata('@fixture/review', '1.0.0')
    expect(metadata.artifact.sha512).toHaveLength(128)

    const audit = await h.services.repository.listAudit({ targetType: 'submission', targetId: submission.id })
    expect(audit.map((event) => event.action)).toEqual(['submission.created', 'submission.approved'])
  })

  it('refuses a second approval of the same submission', async () => {
    const h = harness()
    const submission = await pending(h)
    await h.services.review.approve(submission.id, {}, reviewer())
    await expect(h.services.review.approve(submission.id, {}, reviewer())).rejects.toThrow(/already published/i)
  })

  it('refuses to approve a rejected submission', async () => {
    const h = harness()
    const submission = await pending(h)
    await h.services.review.reject(submission.id, { reason: 'no' }, reviewer())
    await expect(h.services.review.approve(submission.id, {}, reviewer())).rejects.toThrow(/rejected or withdrawn/i)
  })

  it('keeps the published version immutable', async () => {
    const h = harness()
    const submission = await pending(h)
    await h.services.review.approve(submission.id, {}, reviewer())
    const version = await h.services.repository.getVersion(
      (await h.services.repository.getPluginByName('@fixture/review'))!.id,
      '1.0.0',
    )
    await expect(
      h.services.repository.updateVersion(version!.id, { status: 'PENDING' }),
    ).rejects.toThrow(/immutable/i)
  })
})

describe('rejection', () => {
  it('records the reason and keeps the version unpublished', async () => {
    const h = harness()
    const submission = await pending(h)
    const rejected = await h.services.review.reject(submission.id, { reason: 'missing lib/' }, reviewer())

    expect(rejected.status).toBe('rejected')
    expect(rejected.rejectionReason).toBe('missing lib/')
    await expect(h.services.catalog.getPlugin('@fixture/review')).rejects.toThrow(/no such plugin/i)
  })

  it('refuses a second rejection', async () => {
    const h = harness()
    const submission = await pending(h)
    await h.services.review.reject(submission.id, { reason: 'first' }, reviewer())
    await expect(h.services.review.reject(submission.id, { reason: 'again' }, reviewer())).rejects.toThrow(
      /already rejected/i,
    )
  })

  it('refuses to reject a published version', async () => {
    const h = harness()
    const submission = await pending(h)
    await h.services.review.approve(submission.id, {}, reviewer())
    await expect(h.services.review.reject(submission.id, { reason: 'late' }, reviewer())).rejects.toThrow(
      /cannot be rejected/i,
    )
  })
})

describe('withdrawal', () => {
  it('withdraws a plugin from the catalog and audits it', async () => {
    const h = harness()
    const submission = await pending(h)
    await h.services.review.approve(submission.id, {}, reviewer())

    const result = await h.services.review.withdrawPlugin('@fixture/review', { reason: 'deprecated' }, admin())
    expect(result).toEqual({ name: '@fixture/review', status: 'withdrawn' })

    const plugin = await h.services.repository.getPluginByName('@fixture/review')
    expect(plugin?.status).toBe('WITHDRAWN')
    const audit = await h.services.repository.listAudit({ targetType: 'plugin', targetId: plugin!.id })
    expect(audit.map((event) => event.action)).toContain('plugin.withdrawn')
  })

  it('refuses a double withdrawal', async () => {
    const h = harness()
    const submission = await pending(h)
    await h.services.review.approve(submission.id, {}, reviewer())
    await h.services.review.withdrawPlugin('@fixture/review', {}, admin())
    await expect(h.services.review.withdrawPlugin('@fixture/review', {}, admin())).rejects.toThrow(
      /already withdrawn/i,
    )
  })

  it('withdraws one version and audits it', async () => {
    const h = harness()
    const submission = await pending(h)
    await h.services.review.approve(submission.id, {}, reviewer())
    const result = await h.services.review.withdrawVersion('@fixture/review', '1.0.0', {}, admin())
    expect(result.status).toBe('withdrawn')

    // The plugin has no approved version left, so it leaves the public catalog
    // entirely rather than advertising an install that would 404.
    await expect(
      h.services.catalog.getInstallationMetadata('@fixture/review', '1.0.0'),
    ).rejects.toThrow(/no such plugin|no such approved version/i)

    const plugin = await h.services.repository.getPluginByName('@fixture/review')
    // The version audit row is keyed by the version row id, not the plugin id.
    const versions = await h.services.repository.listVersions(plugin!.id)
    const versionAudit = await h.services.repository.listAudit({
      targetType: 'version',
      targetId: versions[0]!.id,
    })
    expect(versionAudit.map((event) => event.action)).toEqual(['version.withdrawn'])
  })
})

describe('review queue', () => {
  it('lists submissions for reviewers, filtered by status', async () => {
    const h = harness()
    const first = await pending(h, '@fixture/one')
    await pending(h, '@fixture/two')
    await h.services.review.reject(first.id, { reason: 'nope' }, reviewer())

    const all = await h.services.review.queue({ page: 1, pageSize: 20 }, reviewer())
    expect(all.items).toHaveLength(2)

    const rejected = await h.services.review.queue({ page: 1, pageSize: 20, status: 'rejected' }, reviewer())
    expect(rejected.items.map((item) => item.pluginName)).toEqual(['@fixture/one'])
  })
})
