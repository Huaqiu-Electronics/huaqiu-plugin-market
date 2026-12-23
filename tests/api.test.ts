/**
 * Route-level tests: thin handlers over the real service graph, driven through
 * the actual `Request`/`Response` boundary.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { buildServices, setServicesForTesting, type Services } from '@/lib/container'
import { createMemoryRepository } from '@/infrastructure/database/memory-repository'
import { createDevIdentityProvider } from '@/modules/identity/providers/dev'
import { harness, createMemoryUploadStorage, testConfig, type Harness } from './support/harness'
import { pluginZip, skillZip } from './support/zip'

import * as categoriesRoute from '@/app/api/v1/categories/route'
import * as artifactsRoute from '@/app/api/v1/artifacts/route'
import * as artifactRoute from '@/app/api/v1/artifacts/[id]/route'
import * as versionsRoute from '@/app/api/v1/artifacts/[id]/versions/route'
import * as versionRoute from '@/app/api/v1/artifacts/[id]/versions/[version]/route'
import * as checkUpdatesRoute from '@/app/api/v1/artifacts/check-updates/route'
import * as uploadsRoute from '@/app/api/v1/uploads/route'
import * as meArtifactsRoute from '@/app/api/v1/me/artifacts/route'
import * as meSubmissionsRoute from '@/app/api/v1/me/submissions/route'
import * as meSubmissionRoute from '@/app/api/v1/me/submissions/[id]/route'
import * as resubmitRoute from '@/app/api/v1/submissions/[id]/resubmit/route'
import * as adminQueueRoute from '@/app/api/v1/admin/submissions/route'
import * as adminSubmissionRoute from '@/app/api/v1/admin/submissions/[id]/route'
import * as approveRoute from '@/app/api/v1/admin/submissions/[id]/approve/route'
import * as rejectRoute from '@/app/api/v1/admin/submissions/[id]/reject/route'
import * as adminArtifactRoute from '@/app/api/v1/admin/submissions/[id]/artifact/route'
import * as withdrawArtifactRoute from '@/app/api/v1/admin/artifacts/[id]/withdraw/route'
import * as withdrawVersionRoute from '@/app/api/v1/admin/artifacts/[id]/versions/[version]/withdraw/route'
import * as releaseRoute from '@/app/api/v1/admin/reservations/[type]/[name]/release/route'
import * as filesRoute from '@/app/api/v1/files/[...path]/route'
import * as healthRoute from '@/app/api/v1/health/route'

const BASE = 'http://marketplace.test'

let h: Harness
let services: Services

beforeEach(() => {
  h = harness()
  services = h.services
  setServicesForTesting(services)
})

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) })

async function bodyOf<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T
}

function jsonRequest(url: string, options: { actor?: string; method?: string; body?: unknown } = {}): Request {
  const headers = new Headers()
  if (options.actor !== undefined) headers.set('x-dev-user', options.actor)
  if (options.body !== undefined) headers.set('content-type', 'application/json')
  return new Request(`${BASE}${url}`, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
}

async function uploadViaRoute(actor: string, bytes: Buffer, fileName = 'fixture.zip'): Promise<{ id: string; artifact: { url: string; sha512: string; size: number } }> {
  const response = await uploadsRoute.POST(h.uploadRequest(bytes, { actor, fileName }))
  expect(response.status).toBe(201)
  return bodyOf(response)
}

async function submitViaRoute(actor: string, bytes: Buffer, overrides: Record<string, unknown> = {}) {
  const upload = await uploadViaRoute(actor, bytes)
  const response = await artifactsRoute.POST(
    jsonRequest('/api/v1/artifacts', {
      actor,
      method: 'POST',
      body: {
        uploadId: upload.id,
        type: 'plugin',
        name: 'route-plugin',
        version: '1.0.0',
        displayName: 'Route Plugin',
        shortDescription: 'A plugin submitted through the routes.',
        categoryId: 'pcb-design',
        license: 'MIT',
        compatibility: {},
        ...overrides,
      },
    }),
  )
  return { upload, response }
}

describe('public catalog routes', () => {
  it('serve categories, listing, detail, versions and installation metadata', async () => {
    const cat = await categoriesRoute.GET()
    expect(cat.status).toBe(200)
    const cats = await bodyOf<{ items: { id: string }[] }>(cat)
    expect(cats.items.map((item) => item.id)).toContain('pcb-design')

    const empty = await artifactsRoute.GET(jsonRequest('/api/v1/artifacts'))
    expect(empty.status).toBe(200)
    expect(await bodyOf(empty)).toMatchObject({ items: [], page: 1, pageSize: 20, total: 0, totalPages: 1 })

    const { response } = await submitViaRoute('alice', pluginZip({ name: 'route-plugin', version: '1.0.0' }))
    expect(response.status).toBe(201)
    const submission = await bodyOf<{ id: string; status: string }>(response)
    expect(submission.status).toBe('submitted')

    // Pending → no public detail yet.
    const pendingList = await bodyOf<{ total: number }>(await artifactsRoute.GET(jsonRequest('/api/v1/artifacts')))
    expect(pendingList.total).toBe(0)

    const approve = await approveRoute.POST(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}/approve`, { actor: 'reviewer', method: 'POST', body: {} }),
      params({ id: submission.id }),
    )
    expect(approve.status).toBe(200)

    const list = await bodyOf<{ items: { id: string; name: string; latestVersion: string }[]; total: number }>(
      await artifactsRoute.GET(jsonRequest('/api/v1/artifacts?type=plugin&q=route&pageSize=5')),
    )
    expect(list.total).toBe(1)
    const artifact = list.items[0]!
    expect(artifact).toMatchObject({ name: 'route-plugin', latestVersion: '1.0.0' })

    const detail = await bodyOf<{ versions: { version: string }[]; status: string }>(
      await artifactRoute.GET(jsonRequest(`/api/v1/artifacts/${artifact.id}`), params({ id: artifact.id })),
    )
    expect(detail.versions.map((item) => item.version)).toEqual(['1.0.0'])

    const versions = await bodyOf<{ items: { version: string }[] }>(
      await versionsRoute.GET(jsonRequest(`/api/v1/artifacts/${artifact.id}/versions`), params({ id: artifact.id })),
    )
    expect(versions.items).toHaveLength(1)

    const meta = await versionRoute.GET(
      jsonRequest(`/api/v1/artifacts/${artifact.id}/versions/1.0.0`),
      params({ id: artifact.id, version: '1.0.0' }),
    )
    expect(meta.status).toBe(200)
    const metadata = await bodyOf<{ artifact: { url: string }; market: { type: string } }>(meta)
    expect(metadata.market.type).toBe('plugin')
    expect(metadata.artifact.url).toContain('/api/v1/files/')

    const missing = await versionRoute.GET(
      jsonRequest(`/api/v1/artifacts/${artifact.id}/versions/9.9.9`),
      params({ id: artifact.id, version: '9.9.9' }),
    )
    expect(missing.status).toBe(404)
    expect(await bodyOf(missing)).toMatchObject({ error: { code: 'not_found' } })
  })

  it('rejects malformed list queries with the error envelope', async () => {
    const bad = await artifactsRoute.GET(jsonRequest('/api/v1/artifacts?pageSize=1000'))
    expect(bad.status).toBe(400)
    const body = await bodyOf<{ error: { code: string; message: string; details?: unknown } }>(bad)
    expect(body.error.code).toBe('invalid_input')
    expect(typeof body.error.message).toBe('string')
    expect(body.error.details).toBeDefined()
  })
})

describe('upload and publishing routes', () => {
  it('uploads multipart, enforces auth, and returns contract-shaped responses', async () => {
    const unauth = await uploadsRoute.POST(new Request(`${BASE}/api/v1/uploads`, { method: 'POST', body: new FormData() }))
    expect(unauth.status).toBe(401)
    expect(await bodyOf(unauth)).toMatchObject({ error: { code: 'unauthorized' } })

    const bytes = skillZip({ name: 'route-skill', version: '1.0.0' })
    const upload = await uploadViaRoute('alice', bytes, 'route-skill-1.0.0.zip')
    expect(upload.id).toMatch(/^upl_/)
    const listed = await uploadsRoute.GET(jsonRequest('/api/v1/uploads', { actor: 'alice' }))
    expect(listed.status).toBe(200)
    expect(await bodyOf<{ total: number }>(listed)).toMatchObject({ total: 1 })

    const submitted = await artifactsRoute.POST(
      jsonRequest('/api/v1/artifacts', {
        actor: 'alice',
        method: 'POST',
        body: {
          uploadId: upload.id,
          type: 'skill',
          name: 'route-skill',
          version: '1.0.0',
          displayName: 'Route Skill',
          shortDescription: 'A skill submitted through the routes.',
          categoryId: 'design-review',
          license: 'MIT',
          compatibility: {},
        },
      }),
    )
    expect(submitted.status).toBe(201)
    const submission = await bodyOf<{ id: string; type: string; artifact: { url: string } }>(submitted)
    expect(submission.type).toBe('skill')
    expect(submission.artifact.url).toBe(upload.artifact.url)

    // A second submission with the same upload is a conflict.
    const reused = await artifactsRoute.POST(
      jsonRequest('/api/v1/artifacts', {
        actor: 'alice',
        method: 'POST',
        body: {
          uploadId: upload.id,
          type: 'skill',
          name: 'route-skill',
          version: '1.0.1',
          displayName: 'Route Skill',
          shortDescription: 'Reuse attempt.',
          categoryId: 'design-review',
          license: 'MIT',
          compatibility: {},
        },
      }),
    )
    expect(reused.status).toBe(409)
    expect((await bodyOf<{ error: { code: string } }>(reused)).error.code).toBe('conflict')
  })

  it('serves stored upload bytes from the files route and 404s unknown ids', async () => {
    const bytes = pluginZip({ name: 'file-plugin', version: '1.0.0' })
    const upload = await uploadViaRoute('alice', bytes, 'file-plugin.zip')
    const files = await filesRoute.GET(
      new Request(`${BASE}${new URL(upload.artifact.url).pathname}`),
      { params: Promise.resolve({ path: [upload.id, 'file-plugin.zip'] }) },
    )
    expect(files.status).toBe(200)
    expect(files.headers.get('content-type')).toBe('application/zip')
    expect(files.headers.get('content-disposition')).toContain('attachment')
    expect(files.headers.get('x-artifact-sha512')).toBe(upload.artifact.sha512)
    expect(Buffer.from(await files.arrayBuffer()).equals(bytes)).toBe(true)

    const missing = await filesRoute.GET(
      new Request(`${BASE}/api/v1/files/upl_missing/x.zip`),
      { params: Promise.resolve({ path: ['upl_missing', 'x.zip'] }) },
    )
    expect(missing.status).toBe(404)
  })

  it('edits artifact metadata over PATCH and enforces ownership', async () => {
    const { response } = await submitViaRoute('alice', pluginZip({ name: 'route-plugin', version: '1.0.0' }))
    const submission = await bodyOf<{ id: string }>(response)
    await approveRoute.POST(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}/approve`, { actor: 'reviewer', method: 'POST', body: {} }),
      params({ id: submission.id }),
    )
    const artifact = await services.repository.getArtifactByTypeName('plugin', 'route-plugin')

    const denied = await artifactRoute.PATCH(
      jsonRequest(`/api/v1/artifacts/${artifact!.id}`, { actor: 'bob', method: 'PATCH', body: { shortDescription: 'Hijacked.' } }),
      params({ id: artifact!.id }),
    )
    expect(denied.status).toBe(403)

    const patched = await artifactRoute.PATCH(
      jsonRequest(`/api/v1/artifacts/${artifact!.id}`, {
        actor: 'alice',
        method: 'PATCH',
        body: { shortDescription: 'Updated summary.', categoryId: 'bom' },
      }),
      params({ id: artifact!.id }),
    )
    expect(patched.status).toBe(200)
    expect(await bodyOf(patched)).toMatchObject({ shortDescription: 'Updated summary.', categoryId: 'bom' })
  })

  it('submits new versions and resubmits rejected submissions over the routes', async () => {
    const { response } = await submitViaRoute('alice', pluginZip({ name: 'route-plugin', version: '1.0.0' }))
    const submission = await bodyOf<{ id: string }>(response)
    const artifact = await services.repository.getArtifactByTypeName('plugin', 'route-plugin')

    // Reject then resubmit with a fresh upload.
    const reject = await rejectRoute.POST(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}/reject`, {
        actor: 'reviewer',
        method: 'POST',
        body: { reason: 'Needs a README.' },
      }),
      params({ id: submission.id }),
    )
    expect(reject.status).toBe(200)
    const rejected = await bodyOf<{ status: string; rejectionReason: string }>(reject)
    expect(rejected).toMatchObject({ status: 'rejected', rejectionReason: 'Needs a README.' })

    const upload = await uploadViaRoute('alice', pluginZip({ name: 'route-plugin', version: '1.0.0', extra: { 'README.md': 'docs' } }))
    const resubmit = await resubmitRoute.POST(
      jsonRequest(`/api/v1/submissions/${submission.id}/resubmit`, {
        actor: 'alice',
        method: 'POST',
        body: { uploadId: upload.id, releaseNotes: 'Added README.' },
      }),
      params({ id: submission.id }),
    )
    expect(resubmit.status).toBe(200)
    expect(await bodyOf(resubmit)).toMatchObject({ id: submission.id, status: 'submitted', uploadId: upload.id })

    await approveRoute.POST(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}/approve`, { actor: 'reviewer', method: 'POST', body: {} }),
      params({ id: submission.id }),
    )

    // New version 1.1.0.
    const v2 = await uploadViaRoute('alice', pluginZip({ name: 'route-plugin', version: '1.1.0' }))
    const newVersion = await versionsRoute.POST(
      jsonRequest(`/api/v1/artifacts/${artifact!.id}/versions`, {
        actor: 'alice',
        method: 'POST',
        body: { uploadId: v2.id, version: '1.1.0', compatibility: {} },
      }),
      params({ id: artifact!.id }),
    )
    expect(newVersion.status).toBe(201)
    const versionSubmission = await bodyOf<{ id: string; version: string }>(newVersion)
    expect(versionSubmission.version).toBe('1.1.0')

    // Before approval the catalog still shows 1.0.0.
    const detail = await bodyOf<{ latestVersion: string }>(
      await artifactRoute.GET(jsonRequest(`/api/v1/artifacts/${artifact!.id}`), params({ id: artifact!.id })),
    )
    expect(detail.latestVersion).toBe('1.0.0')
  })
})

describe('me and admin routes', () => {
  it('serves own artifacts, own submissions and single submission access control', async () => {
    const { response } = await submitViaRoute('alice', pluginZip({ name: 'route-plugin', version: '1.0.0' }))
    const mine = await bodyOf<{ id: string }>(response)
    const other = await submitViaRoute('bob', pluginZip({ name: 'bob-plugin', version: '1.0.0' }), { name: 'bob-plugin' })
    const bobSubmission = await bodyOf<{ id: string }>(other.response)

    const artifacts = await meArtifactsRoute.GET(jsonRequest('/api/v1/me/artifacts', { actor: 'alice' }))
    expect(artifacts.status).toBe(200)
    const owned = await bodyOf<{ items: { name: string; status: string; latestVersion: string | null }[] }>(artifacts)
    expect(owned.items).toMatchObject([{ name: 'route-plugin', status: 'active', latestVersion: null }])

    const submissions = await meSubmissionsRoute.GET(jsonRequest('/api/v1/me/submissions', { actor: 'alice' }))
    const page = await bodyOf<{ items: { id: string }[]; total: number }>(submissions)
    expect(page.total).toBe(1)
    expect(page.items[0]?.id).toBe(mine.id)

    const ownDetail = await meSubmissionRoute.GET(jsonRequest(`/api/v1/me/submissions/${mine.id}`, { actor: 'alice' }), params({ id: mine.id }))
    expect(ownDetail.status).toBe(200)
    const foreign = await meSubmissionRoute.GET(
      jsonRequest(`/api/v1/me/submissions/${bobSubmission.id}`, { actor: 'alice' }),
      params({ id: bobSubmission.id }),
    )
    expect(foreign.status).toBe(404)
    const asReviewer = await meSubmissionRoute.GET(
      jsonRequest(`/api/v1/me/submissions/${bobSubmission.id}`, { actor: 'reviewer' }),
      params({ id: bobSubmission.id }),
    )
    expect(asReviewer.status).toBe(200)
  })

  it('authorizes the admin queue, decisions, download, withdrawal and reservation release', async () => {
    const uploaded = await uploadViaRoute('alice', pluginZip({ name: 'admin-plugin', version: '1.0.0' }))
    const created = await artifactsRoute.POST(
      jsonRequest('/api/v1/artifacts', {
        actor: 'alice',
        method: 'POST',
        body: {
          uploadId: uploaded.id,
          type: 'plugin',
          name: 'admin-plugin',
          version: '1.0.0',
          displayName: 'Admin Plugin',
          shortDescription: 'Submitted for admin route tests.',
          categoryId: 'pcb-design',
          license: 'MIT',
          compatibility: {},
        },
      }),
    )
    const submission = await bodyOf<{ id: string }>(created)
    const artifact = await services.repository.getArtifactByTypeName('plugin', 'admin-plugin')

    const deniedQueue = await adminQueueRoute.GET(jsonRequest('/api/v1/admin/submissions', { actor: 'alice' }))
    expect(deniedQueue.status).toBe(403)
    const queue = await adminQueueRoute.GET(jsonRequest('/api/v1/admin/submissions?status=submitted', { actor: 'reviewer' }))
    expect(queue.status).toBe(200)
    expect(await bodyOf<{ total: number }>(queue)).toMatchObject({ total: 1 })

    const detail = await adminSubmissionRoute.GET(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}`, { actor: 'reviewer' }),
      params({ id: submission.id }),
    )
    expect(detail.status).toBe(200)

    const deniedDownload = await adminArtifactRoute.GET(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}/artifact`, { actor: 'alice' }),
      params({ id: submission.id }),
    )
    expect(deniedDownload.status).toBe(403)
    const download = await adminArtifactRoute.GET(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}/artifact`, { actor: 'reviewer' }),
      params({ id: submission.id }),
    )
    expect(download.status).toBe(200)
    expect(download.headers.get('content-disposition')).toBe('attachment; filename="admin-plugin-1.0.0.zip"')
    expect(download.headers.get('x-artifact-sha512')).toBe(uploaded.artifact.sha512)

    // Reviewer (not admin) cannot withdraw.
    const deniedWithdraw = await withdrawArtifactRoute.POST(
      jsonRequest(`/api/v1/admin/artifacts/${artifact!.id}/withdraw`, { actor: 'reviewer', method: 'POST', body: {} }),
      params({ id: artifact!.id }),
    )
    expect(deniedWithdraw.status).toBe(403)

    const withdrawn = await withdrawArtifactRoute.POST(
      jsonRequest(`/api/v1/admin/artifacts/${artifact!.id}/withdraw`, { actor: 'admin', method: 'POST', body: { reason: 'Test.' } }),
      params({ id: artifact!.id }),
    )
    expect(withdrawn.status).toBe(200)
    expect(await bodyOf(withdrawn)).toEqual({ id: artifact!.id, type: 'plugin', name: 'admin-plugin', status: 'withdrawn' })

    // Reservation release for an unpublished draft.
    const draftUpload = await uploadViaRoute('alice', pluginZip({ name: 'draft-plugin', version: '1.0.0' }))
    const draft = await artifactsRoute.POST(
      jsonRequest('/api/v1/artifacts', {
        actor: 'alice',
        method: 'POST',
        body: {
          uploadId: draftUpload.id,
          type: 'plugin',
          name: 'draft-plugin',
          version: '1.0.0',
          displayName: 'Draft Plugin',
          shortDescription: 'Draft.',
          categoryId: 'pcb-design',
          license: 'MIT',
          compatibility: {},
        },
      }),
    )
    expect(draft.status).toBe(201)
    const released = await releaseRoute.POST(
      jsonRequest('/api/v1/admin/reservations/plugin/draft-plugin/release', { actor: 'admin', method: 'POST' }),
      params({ type: 'plugin', name: 'draft-plugin' }),
    )
    expect(released.status).toBe(200)
    expect(await bodyOf(released)).toEqual({ type: 'plugin', name: 'draft-plugin', status: 'released' })
  })

  it('withdraws a published version over the route and rejects invalid input', async () => {
    const { response } = await submitViaRoute('alice', pluginZip({ name: 'route-plugin', version: '1.0.0' }))
    const submission = await bodyOf<{ id: string }>(response)
    await approveRoute.POST(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}/approve`, { actor: 'reviewer', method: 'POST', body: {} }),
      params({ id: submission.id }),
    )
    const artifact = await services.repository.getArtifactByTypeName('plugin', 'route-plugin')

    const invalid = await approveRoute.POST(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}/approve`, { actor: 'reviewer', method: 'POST', body: { comment: 'x'.repeat(5000) } }),
      params({ id: submission.id }),
    )
    expect(invalid.status).toBe(400)

    const withdrawn = await withdrawVersionRoute.POST(
      jsonRequest(`/api/v1/admin/artifacts/${artifact!.id}/versions/1.0.0/withdraw`, { actor: 'admin', method: 'POST', body: {} }),
      params({ id: artifact!.id, version: '1.0.0' }),
    )
    expect(withdrawn.status).toBe(200)
    expect(await bodyOf(withdrawn)).toMatchObject({ id: artifact!.id, version: '1.0.0', status: 'withdrawn' })
  })
})

describe('check-updates and health routes', () => {
  it('checks updates and filters invalid entries', async () => {
    const { response } = await submitViaRoute('alice', pluginZip({ name: 'route-plugin', version: '1.0.0' }))
    const submission = await bodyOf<{ id: string }>(response)
    await approveRoute.POST(
      jsonRequest(`/api/v1/admin/submissions/${submission.id}/approve`, { actor: 'reviewer', method: 'POST', body: {} }),
      params({ id: submission.id }),
    )

    const updated = await checkUpdatesRoute.POST(
      jsonRequest('/api/v1/artifacts/check-updates', {
        method: 'POST',
        body: { artifacts: [{ type: 'plugin', name: 'route-plugin', version: '0.9.0' }] },
      }),
    )
    expect(updated.status).toBe(200)
    const result = await bodyOf<{ updates: { latestVersion: string; installedVersion: string }[] }>(updated)
    expect(result.updates).toMatchObject([{ installedVersion: '0.9.0', latestVersion: '1.0.0' }])

    const invalid = await checkUpdatesRoute.POST(
      jsonRequest('/api/v1/artifacts/check-updates', {
        method: 'POST',
        body: { artifacts: [{ type: 'plugin', name: 'route-plugin', version: 'latest' }] },
      }),
    )
    expect(invalid.status).toBe(400)
  })

  it('reports health and storage kind', async () => {
    const response = await healthRoute.GET()
    expect(response.status).toBe(200)
    expect(await bodyOf(response)).toMatchObject({ status: 'ok', database: 'ok', storage: 'memory' })
  })

  it('keeps the service graph swappable between tests', () => {
    const other = buildServices({
      config: testConfig(),
      repository: createMemoryRepository(),
      storage: createMemoryUploadStorage(),
      identity: createDevIdentityProvider(),
    })
    expect(other.storage.kind).toBe('memory')
  })
})
