/**
 * HTTP boundary tests.
 *
 * These drive the real route handlers with real `Request` objects and the real
 * error mapping, so the status codes, error codes and authentication refusals a
 * DSH client sees are exercised rather than assumed.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { buildServices, setServicesForTesting } from '@/lib/container'
import { createMemoryRepository } from '@/infrastructure/database/memory-repository'
import { createStubArtifactSource } from '@/modules/distribution/allowlist'
import { createDevIdentityProvider } from '@/modules/identity/providers/dev'
import { sha512Of } from '@/modules/distribution/artifact'
import { pluginZip } from './support/zip'
import { submissionBody, testConfig } from './support/harness'
import { GET as listPlugins } from '@/app/api/v1/plugins/route'
import { GET as getPlugin } from '@/app/api/v1/plugins/[name]/route'
import { GET as getVersions } from '@/app/api/v1/plugins/[name]/versions/route'
import { GET as getVersion } from '@/app/api/v1/plugins/[name]/versions/[version]/route'
import { POST as createSubmission } from '@/app/api/v1/submissions/route'
import { GET as getSubmission } from '@/app/api/v1/submissions/[id]/route'
import { GET as adminQueue } from '@/app/api/v1/admin/submissions/route'
import { POST as approve } from '@/app/api/v1/admin/submissions/[id]/approve/route'
import { POST as reject } from '@/app/api/v1/admin/submissions/[id]/reject/route'
import { POST as withdraw } from '@/app/api/v1/admin/plugins/[name]/withdraw/route'
import { GET as health } from '@/app/api/health/route'

const BASE = 'http://marketplace.test'

interface Context<T> {
  params: Promise<T>
}

const params = <T extends Record<string, string>>(value: T): Context<T> => ({ params: Promise.resolve(value) })

function request(path: string, options: { method?: string; actor?: string; roles?: string; body?: unknown } = {}): Request {
  const headers = new Headers()
  if (options.actor !== undefined) headers.set('x-dev-user', options.actor)
  if (options.roles !== undefined) headers.set('x-dev-roles', options.roles)
  if (options.body !== undefined) headers.set('content-type', 'application/json')
  return new Request(`${BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
}

interface Fixture {
  readonly archives: Map<string, Buffer>
  readonly body: (name?: string) => Record<string, unknown>
}

/** Fresh service graph per test; returns a helper that builds submission bodies. */
function install(env: Record<string, string> = {}): Fixture {
  const archives = new Map<string, Buffer>()
  const services = buildServices({
    config: testConfig(env),
    repository: createMemoryRepository(),
    artifactSource: createStubArtifactSource(archives),
    identity: createDevIdentityProvider(),
  })
  setServicesForTesting(services)
  return {
    archives,
    body(name = '@fixture/api') {
      const bytes = pluginZip({ name, version: '1.0.0' })
      const url = `https://www.eda.cn/${name.replace(/[^a-z0-9]/gi, '-')}-1.0.0.zip`
      archives.set(url, bytes)
      return submissionBody({
        name,
        version: '1.0.0',
        artifact: { url, sha512: sha512Of(bytes), size: bytes.length },
      })
    },
  }
}

beforeEach(() => {
  setServicesForTesting(undefined)
})

describe('public catalog routes', () => {
  it('serves an empty catalog with pagination facts', async () => {
    install()
    const response = await listPlugins(request('/api/v1/plugins'))
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({ items: [], page: 1, pageSize: 20, total: 0, totalPages: 1 })
  })

  it('refuses an invalid query with a coded error body', async () => {
    install()
    const response = await listPlugins(request('/api/v1/plugins?pageSize=1000'))
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe('invalid_input')
  })

  it('reports a missing plugin as not_found', async () => {
    install()
    const response = await getPlugin(request('/api/v1/plugins/@nope/missing'), params({ name: '@nope/missing' }))
    expect(response.status).toBe(404)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('not_found')
  })

  it('refuses a malformed plugin name', async () => {
    install()
    const response = await getPlugin(request('/api/v1/plugins/x'), params({ name: 'Not A Name' }))
    expect(response.status).toBe(400)
  })

  it('publishes through the queue, then serves the catalog and installation metadata', async () => {
    const fixture = install()
    const created = await createSubmission(
      request('/api/v1/submissions', { method: 'POST', actor: 'alice', body: fixture.body() }),
    )
    expect(created.status).toBe(201)
    const submission = (await created.json()) as { id: string }

    const approved = await approve(
      request(`/api/v1/admin/submissions/${submission.id}/approve`, {
        method: 'POST',
        actor: 'reviewer',
        roles: 'reviewer',
        body: {},
      }),
      params({ id: submission.id }),
    )
    expect(approved.status).toBe(200)

    const list = await listPlugins(request('/api/v1/plugins'))
    const listed = (await list.json()) as { items: { name: string; latestVersion: string }[] }
    expect(listed.items[0]).toMatchObject({ name: '@fixture/api', latestVersion: '1.0.0' })

    const versions = await getVersions(
      request('/api/v1/plugins/@fixture%2Fapi/versions'),
      params({ name: '@fixture%2Fapi' }),
    )
    expect(versions.status).toBe(200)

    const metadata = await getVersion(
      request('/api/v1/plugins/@fixture%2Fapi/versions/1.0.0'),
      params({ name: '@fixture%2Fapi', version: '1.0.0' }),
    )
    expect(metadata.status).toBe(200)
    const payload = (await metadata.json()) as { artifact: { sha512: string; url: string } }
    expect(payload.artifact.sha512).toHaveLength(128)
  })
})

describe('submission routes', () => {
  it('refuses an anonymous submission', async () => {
    const fixture = install()
    const response = await createSubmission(
      request('/api/v1/submissions', { method: 'POST', body: fixture.body() }),
    )
    expect(response.status).toBe(401)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('unauthorized')
  })

  it('hides another contributor\'s submission behind a 404', async () => {
    const fixture = install()
    const created = await createSubmission(
      request('/api/v1/submissions', { method: 'POST', actor: 'alice', body: fixture.body() }),
    )
    const { id } = (await created.json()) as { id: string }

    const foreign = await getSubmission(
      request(`/api/v1/submissions/${id}`, { actor: 'bob' }),
      params({ id }),
    )
    expect(foreign.status).toBe(404)

    const own = await getSubmission(request(`/api/v1/submissions/${id}`, { actor: 'alice' }), params({ id }))
    expect(own.status).toBe(200)
  })

  it('rate limits a burst of submissions', async () => {
    const fixture = install({ RATE_LIMIT_SUBMISSIONS_PER_MINUTE: '1' })
    const first = await createSubmission(
      request('/api/v1/submissions', { method: 'POST', actor: 'alice', body: fixture.body() }),
    )
    expect(first.status).toBe(201)

    const second = await createSubmission(
      request('/api/v1/submissions', { method: 'POST', actor: 'alice', body: fixture.body('@fixture/api2') }),
    )
    expect(second.status).toBe(429)
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe('rate_limited')
  })
})

describe('admin routes', () => {
  it('refuses the queue to a contributor and allows a reviewer', async () => {
    const fixture = install()
    const created = await createSubmission(
      request('/api/v1/submissions', { method: 'POST', actor: 'alice', body: fixture.body() }),
    )
    void created

    const denied = await adminQueue(request('/api/v1/admin/submissions', { actor: 'alice' }))
    expect(denied.status).toBe(403)

    const allowed = await adminQueue(request('/api/v1/admin/submissions', { actor: 'reviewer', roles: 'reviewer' }))
    expect(allowed.status).toBe(200)
    const body = (await allowed.json()) as { items: unknown[]; total: number }
    expect(body.total).toBe(1)
  })

  it('refuses approval without a role', async () => {
    const fixture = install()
    const created = await createSubmission(
      request('/api/v1/submissions', { method: 'POST', actor: 'alice', body: fixture.body() }),
    )
    const { id } = (await created.json()) as { id: string }
    const response = await approve(
      request(`/api/v1/admin/submissions/${id}/approve`, { method: 'POST', actor: 'alice', body: {} }),
      params({ id }),
    )
    expect(response.status).toBe(403)
  })

  it('requires a rejection reason', async () => {
    const fixture = install()
    const created = await createSubmission(
      request('/api/v1/submissions', { method: 'POST', actor: 'alice', body: fixture.body() }),
    )
    const { id } = (await created.json()) as { id: string }
    const response = await reject(
      request(`/api/v1/admin/submissions/${id}/reject`, {
        method: 'POST',
        actor: 'reviewer',
        roles: 'reviewer',
        body: { reason: '' },
      }),
      params({ id }),
    )
    expect(response.status).toBe(400)
  })

  it('requires the admin role to withdraw', async () => {
    const fixture = install()
    const created = await createSubmission(
      request('/api/v1/submissions', { method: 'POST', actor: 'alice', body: fixture.body() }),
    )
    const { id } = (await created.json()) as { id: string }
    await approve(
      request(`/api/v1/admin/submissions/${id}/approve`, {
        method: 'POST',
        actor: 'reviewer',
        roles: 'reviewer',
        body: {},
      }),
      params({ id }),
    )

    const denied = await withdraw(
      request('/api/v1/admin/plugins/@fixture%2Fapi/withdraw', {
        method: 'POST',
        actor: 'reviewer',
        roles: 'reviewer',
        body: {},
      }),
      params({ name: '@fixture%2Fapi' }),
    )
    expect(denied.status).toBe(403)

    const allowed = await withdraw(
      request('/api/v1/admin/plugins/@fixture%2Fapi/withdraw', {
        method: 'POST',
        actor: 'admin',
        roles: 'admin',
        body: { reason: 'test' },
      }),
      params({ name: '@fixture%2Fapi' }),
    )
    expect(allowed.status).toBe(200)
  })
})

describe('health', () => {
  it('reports an unconfigured database without failing', async () => {
    install()
    const response = await health()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'ok', database: 'unconfigured' })
  })
})
