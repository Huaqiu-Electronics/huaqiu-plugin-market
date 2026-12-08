/**
 * The artifact download behind a submission.
 *
 * The queue links the plugin name at this route so a reviewer can open the bytes
 * they are being asked to approve. These tests drive the real handler: the file
 * name, the digest header and the byte-for-byte body are all visible here.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { buildServices, setServicesForTesting } from '@/lib/container'
import { createMemoryRepository } from '@/infrastructure/database/memory-repository'
import { createStubArtifactSource } from '@/modules/distribution/allowlist'
import { createDevIdentityProvider } from '@/modules/identity/providers/dev'
import { sha512Of } from '@/modules/distribution/artifact'
import { GET as download } from '@/app/admin/submissions/[id]/artifact/route'
import { downloadName } from '@/lib/download-name'
import { POST as createSubmission } from '@/app/api/v1/submissions/route'
import { pluginZip } from './support/zip'
import { submissionBody, testConfig } from './support/harness'

const BASE = 'http://marketplace.test'
const params = (id: string) => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  setServicesForTesting(undefined)
})

interface Fixture {
  readonly id: string
  readonly name: string
  readonly bytes: Buffer
  readonly url: string
  /** The archives the stub source serves, so a test can age an object out. */
  readonly archives: Map<string, Buffer>
}

/** Submit one fixture plugin as `alice`, with the services installed for `getServices()`. */
async function submitted(name = '@fixture/download'): Promise<Fixture> {
  const archives = new Map<string, Buffer>()
  setServicesForTesting(
    buildServices({
      config: testConfig(),
      repository: createMemoryRepository(),
      artifactSource: createStubArtifactSource(archives),
      identity: createDevIdentityProvider(),
    }),
  )

  const bytes = pluginZip({ name, version: '1.0.0' })
  const url = `https://www.eda.cn/${name.replace(/[^a-z0-9]/gi, '-')}-1.0.0.zip`
  archives.set(url, bytes)

  const created = await createSubmission(
    new Request(`${BASE}/api/v1/submissions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dev-user': 'alice' },
      body: JSON.stringify(
        submissionBody({ name, version: '1.0.0', artifact: { url, sha512: sha512Of(bytes), size: bytes.length } }),
      ),
    }),
  )
  expect(created.status).toBe(201)
  const { id } = (await created.json()) as { id: string }
  return { id, name, bytes, url, archives }
}

function request(id: string, actor?: string, roles?: string): Request {
  const headers = new Headers()
  if (actor !== undefined) headers.set('x-dev-user', actor)
  if (roles !== undefined) headers.set('x-dev-roles', roles)
  return new Request(`${BASE}/admin/submissions/${id}/artifact`, { headers })
}

describe('artifact download', () => {
  it('serves the exact bytes that were submitted, as an attachment', async () => {
    const submission = await submitted()
    const response = await download(request(submission.id, 'reviewer', 'reviewer'), params(submission.id))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/zip')
    expect(response.headers.get('content-disposition'))
      .toBe('attachment; filename="fixture-download-1.0.0.zip"')
    expect(response.headers.get('content-length')).toBe(String(submission.bytes.length))
    // The digest the queue shows, so the file can be checked offline.
    expect(response.headers.get('x-artifact-sha512')).toBe(sha512Of(submission.bytes))

    const received = Buffer.from(await response.arrayBuffer())
    expect(received.equals(submission.bytes)).toBe(true)
  })

  it('lets the submitter download their own artifact', async () => {
    const submission = await submitted()
    const response = await download(request(submission.id, 'alice'), params(submission.id))
    expect(response.status).toBe(200)
  })

  it('refuses a caller with no identity', async () => {
    const submission = await submitted()
    const response = await download(request(submission.id), params(submission.id))
    expect(response.status).toBe(401)
  })

  it('answers not_found for another contributor, without confirming the id exists', async () => {
    const submission = await submitted()
    const response = await download(request(submission.id, 'bob'), params(submission.id))
    expect(response.status).toBe(404)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('not_found')
  })

  it('answers not_found for an unknown id', async () => {
    await submitted()
    const response = await download(request('sub_nope', 'reviewer', 'reviewer'), params('sub_nope'))
    expect(response.status).toBe(404)
  })

  it('refuses when storage no longer holds the reviewed bytes', async () => {
    const submission = await submitted()
    // Something replaced the object behind the URL after it was verified.
    submission.archives.set(submission.url, Buffer.from('not the reviewed bytes'))

    const response = await download(request(submission.id, 'reviewer', 'reviewer'), params(submission.id))
    expect(response.status).toBe(409)
    expect(await response.text()).toMatch(/no longer matches the digest/)
  })

  it('reports storage as unavailable rather than as a missing submission', async () => {
    const submission = await submitted()
    submission.archives.delete(submission.url)

    const response = await download(request(submission.id, 'reviewer', 'reviewer'), params(submission.id))
    expect(response.status).toBe(502)
    expect(await response.text()).toMatch(/could not be read from storage/)
  })
})

describe('download filename', () => {
  it('flattens a scope and drops characters a filesystem would refuse', () => {
    expect(downloadName('@fixture/plugin', '1.0.0')).toBe('fixture-plugin-1.0.0.zip')
    expect(downloadName('dsh-tiny-aquarium', '0.3.0')).toBe('dsh-tiny-aquarium-0.3.0.zip')
    expect(downloadName(null, '1.0.0')).toBe('submission-1.0.0.zip')
    expect(downloadName('@scope/a b/c', '1.0.0')).toBe('scope-a-b-c-1.0.0.zip')
    expect(downloadName('///', '2.0.0')).toBe('submission-2.0.0.zip')
  })
})
