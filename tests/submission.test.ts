import { describe, expect, it } from 'vitest'
import { sha512Of } from '@/modules/distribution/artifact'
import { harness, submissionBody } from './support/harness'
import { admin, contributor, reviewer } from './support/flow'
import { buildZip, pluginZip } from './support/zip'

/** Submit one fixture archive; returns the request body used. */
function body(h: ReturnType<typeof harness>, options: {
  name?: string
  version?: string
  bytes?: Buffer
  url?: string
  sha512?: string
} = {}) {
  const name = options.name ?? '@fixture/sub'
  const version = options.version ?? '1.0.0'
  const bytes = options.bytes ?? pluginZip({ name, version })
  const url = options.url ?? `https://www.eda.cn/${version}-${name.replace(/[^a-z0-9]/gi, '-')}.zip`
  const artifact = { url, sha512: options.sha512 ?? sha512Of(bytes), size: bytes.length }
  h.serve(url, bytes)
  return submissionBody({ name, version, artifact })
}

describe('submission authorization', () => {
  it('requires authentication', async () => {
    const h = harness()
    await expect(h.services.submissions.create(body(h) as never, null)).rejects.toThrow(/authentication/i)
  })

  it('refuses a package name owned by another publisher', async () => {
    const h = harness()
    await h.services.submissions.create(body(h), contributor('alice'))
    await expect(
      h.services.submissions.create(body(h, { version: '1.1.0' }), contributor('bob')),
    ).rejects.toThrow(/belongs to another publisher/i)
  })

  it('lets an administrator publish under an existing name', async () => {
    const h = harness()
    await h.services.submissions.create(body(h), contributor('alice'))
    const submission = await h.services.submissions.create(
      body(h, { version: '1.1.0' }),
      admin(),
    )
    expect(submission.status).toBe('submitted')
  })
})

describe('submission workflow', () => {
  it('records a verified submission without publishing it', async () => {
    const h = harness()
    const submission = await h.services.submissions.create(body(h), contributor())
    expect(submission).toMatchObject({
      status: 'submitted',
      pluginName: '@fixture/sub',
      version: '1.0.0',
      submitter: 'Alice',
    })
    expect(submission.artifact.sha512).toHaveLength(128)
    expect(submission.publishedAt).toBeNull()

    const bundle = await h.services.repository.getSubmissionBundle(submission.id)
    expect(bundle?.version.status).toBe('PENDING')
  })

  it('refuses a digest that does not match the bytes, leaving no rows behind', async () => {
    const h = harness()
    const bytes = pluginZip({ name: '@fixture/sub', version: '1.0.0' })
    h.serve('https://www.eda.cn/bad.zip', bytes)
    const forged = submissionBody({
      name: '@fixture/sub',
      version: '1.0.0',
      artifact: { url: 'https://www.eda.cn/bad.zip', sha512: sha512Of(Buffer.from('other')), size: bytes.length },
    })
    await expect(h.services.submissions.create(forged, contributor())).rejects.toThrow(/digest/i)
    expect(await h.services.repository.getPluginByName('@fixture/sub')).toBeNull()
  })

  it('refuses an unsafe archive', async () => {
    const h = harness()
    const bytes = buildZip([
      { name: 'package.json', data: JSON.stringify({ name: '@fixture/sub', version: '1.0.0' }) },
      { name: '../escape.js', data: 'x' },
    ])
    await expect(h.services.submissions.create(body(h, { bytes }) as never, contributor())).rejects.toThrow(
      /traversal/i,
    )
  })

  it('refuses a manifest that disagrees with the submission version', async () => {
    const h = harness()
    const bytes = pluginZip({ name: '@fixture/sub', version: '9.9.9' })
    await expect(h.services.submissions.create(body(h, { bytes }) as never, contributor())).rejects.toThrow(
      /version does not match/i,
    )
  })

  it('refuses a second submission while a version is pending', async () => {
    const h = harness()
    await h.services.submissions.create(body(h), contributor())
    await expect(h.services.submissions.create(body(h), contributor())).rejects.toThrow(/awaiting review/i)
  })

  it('refuses a duplicate of a published version', async () => {
    const h = harness()
    const submission = await h.services.submissions.create(body(h), contributor())
    await h.services.review.approve(submission.id, {}, reviewer())
    await expect(h.services.submissions.create(body(h), contributor())).rejects.toThrow(/already published/i)
  })

  it('keeps two versions of one plugin side by side', async () => {
    const h = harness()
    const first = await h.services.submissions.create(body(h), contributor())
    await h.services.review.approve(first.id, {}, reviewer())
    const second = await h.services.submissions.create(body(h, { version: '1.1.0' }), contributor())
    expect(second.version).toBe('1.1.0')
    const versions = await h.services.repository.listApprovedVersions(
      (await h.services.repository.getPluginByName('@fixture/sub'))!.id,
    )
    expect(versions.map((version) => version.version)).toEqual(['1.0.0'])
  })
})

describe('submission reads', () => {
  it('lets the submitter read their own submission and hides it from others', async () => {
    const h = harness()
    const submission = await h.services.submissions.create(body(h), contributor('alice'))
    await expect(h.services.submissions.get(submission.id, contributor('alice'))).resolves.toBeDefined()
    await expect(h.services.submissions.get(submission.id, contributor('bob'))).rejects.toThrow(/no such/i)
    await expect(h.services.submissions.get(submission.id, reviewer())).resolves.toBeDefined()
  })

  it('lists only the caller\'s submissions for a contributor', async () => {
    const h = harness()
    await h.services.submissions.create(body(h), contributor('alice'))
    await h.services.submissions.create(body(h, { name: '@fixture/other' }), contributor('bob'))

    const mine = await h.services.submissions.list(
      { page: 1, pageSize: 20 },
      contributor('alice'),
    )
    expect(mine.items).toHaveLength(1)
    expect(mine.items[0]?.pluginName).toBe('@fixture/sub')

    const all = await h.services.submissions.list({ page: 1, pageSize: 20 }, reviewer())
    expect(all.items).toHaveLength(2)
  })
})

describe('resubmission', () => {
  it('replaces the artifact of a rejected submission and returns it to the queue', async () => {
    const h = harness()
    const submission = await h.services.submissions.create(body(h), contributor())
    await h.services.review.reject(submission.id, { reason: 'ship the built lib/' }, reviewer())

    const rejected = await h.services.submissions.get(submission.id, contributor())
    expect(rejected.status).toBe('rejected')
    expect(rejected.rejectionReason).toBe('ship the built lib/')

    const fixed = pluginZip({ name: '@fixture/sub', version: '1.0.0', extra: { 'README.md': 'fixed' } })
    const url = 'https://www.eda.cn/fixed.zip'
    h.serve(url, fixed)

    const resubmitted = await h.services.submissions.resubmit(
      submission.id,
      { artifactUrl: url, sha512: sha512Of(fixed), artifactSize: fixed.length, releaseNotes: 'fixed' },
      contributor(),
    )
    expect(resubmitted.status).toBe('submitted')
    expect(resubmitted.rejectionReason).toBeNull()
    expect(resubmitted.artifact.url).toBe(url)
  })

  it('refuses to resubmit anything that is not rejected', async () => {
    const h = harness()
    const submission = await h.services.submissions.create(body(h), contributor())
    await expect(
      h.services.submissions.resubmit(
        submission.id,
        { artifactUrl: 'https://www.eda.cn/x.zip', sha512: sha512Of(Buffer.from('x')), artifactSize: 1 },
        contributor(),
      ),
    ).rejects.toThrow(/only a rejected submission/i)
  })

  it('refuses a resubmission from someone other than the submitter', async () => {
    const h = harness()
    const submission = await h.services.submissions.create(body(h), contributor('alice'))
    await h.services.review.reject(submission.id, { reason: 'needs work' }, reviewer())
    await expect(
      h.services.submissions.resubmit(
        submission.id,
        { artifactUrl: 'https://www.eda.cn/x.zip', sha512: sha512Of(Buffer.from('x')), artifactSize: 1 },
        contributor('bob'),
      ),
    ).rejects.toThrow(/only the submitter/i)
  })
})
