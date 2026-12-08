import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { assertArtifactUrl, createHttpArtifactSource, hostAllowed, isPrivateAddress } from '@/modules/distribution/allowlist'
import { verifyArtifact, sha512Of } from '@/modules/distribution/artifact'
import { createStubArtifactSource } from '@/modules/distribution/allowlist'
import { loadConfig } from '@/lib/config'
import { AppError } from '@/lib/errors'
import { pluginZip } from './support/zip'

const ALLOWED = { allowedHosts: ['www.eda.cn'], maxBytes: 2 * 1024 * 1024, timeoutMs: 5_000 }
const LIMITS = { maxBytes: 2 * 1024 * 1024, maxEntries: 100, maxExpandedBytes: 1024 * 1024, maxCompressionRatio: 200 }

describe('artifact URL policy', () => {
  it('accepts an allow-listed https URL', () => {
    expect(assertArtifactUrl('https://www.eda.cn/a/b.zip', ALLOWED).hostname).toBe('www.eda.cn')
  })

  it('refuses http, other hosts, credentials and odd ports', () => {
    expect(() => assertArtifactUrl('http://www.eda.cn/a.zip', ALLOWED)).toThrow(/HTTPS/i)
    expect(() => assertArtifactUrl('https://evil.example/a.zip', ALLOWED)).toThrow(/approved storage host/i)
    expect(() => assertArtifactUrl('https://user:pass@www.eda.cn/a.zip', ALLOWED)).toThrow(/credentials/i)
    expect(() => assertArtifactUrl('https://www.eda.cn:8443/a.zip', ALLOWED)).toThrow(/default HTTPS port/i)
    expect(() => assertArtifactUrl('https://127.0.0.1/a.zip', ALLOWED)).toThrow(/approved storage host|host, not an address/i)
  })

  it('accepts the host the datastream upload actually returns', () => {
    // Observed live: POST www.eda.cn/openapi/datastream/upload answers
    // result.url = https://file.eda.cn/web1/M00/…zip, so the bytes are served
    // from a host the upload API never names.
    const defaults = { allowedHosts: loadConfig({ NODE_ENV: 'test' } as NodeJS.ProcessEnv).artifactAllowedHosts }
    expect(assertArtifactUrl('https://file.eda.cn/web1/M00/E0/56/a.zip', defaults).hostname).toBe('file.eda.cn')
  })

  it('treats a *.suffix entry as covering subdomains only', () => {
    const wildcard = { allowedHosts: ['*.eda.cn'] }
    expect(assertArtifactUrl('https://file.eda.cn/a.zip', wildcard).hostname).toBe('file.eda.cn')
    expect(hostAllowed('a.b.eda.cn', ['*.eda.cn'])).toBe(true)
    expect(hostAllowed('eda.cn', ['*.eda.cn'])).toBe(false)
    // Not a substring match on the tail of some other registrable name.
    expect(hostAllowed('evil-eda.cn', ['*.eda.cn'])).toBe(false)
    expect(hostAllowed('eda.cn.example', ['*.eda.cn'])).toBe(false)
    expect(() => assertArtifactUrl('https://file.eda.cn/a.zip', { allowedHosts: ['www.eda.cn'] })).toThrow(/approved storage host/i)
  })

  it('classifies private addresses', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1']) {
      expect(isPrivateAddress(address), address).toBe(true)
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '2001:4860:4860::8888']) {
      expect(isPrivateAddress(address), address).toBe(false)
    }
  })
})

describe('artifact download', () => {
  const source = (fetchImpl: typeof fetch) =>
    createHttpArtifactSource({ ...ALLOWED, fetchImpl, resolveHost: async () => ['93.184.216.34'] })

  it('refuses a host that resolves to a private address', async () => {
    const fetchImpl = (async () => new Response('x')) as unknown as typeof fetch
    const client = createHttpArtifactSource({ ...ALLOWED, fetchImpl, resolveHost: async () => ['10.0.0.7'] })
    await expect(client.fetch('https://www.eda.cn/a.zip')).rejects.toThrow(/private address/i)
  })

  it('refuses a body larger than the cap even without content-length', async () => {
    const body = new Uint8Array(4096)
    const fetchImpl = (async () =>
      new Response(body, { status: 200 })) as unknown as typeof fetch
    const client = createHttpArtifactSource({ ...ALLOWED, maxBytes: 1024, fetchImpl, resolveHost: async () => ['93.184.216.34'] })
    await expect(client.fetch('https://www.eda.cn/a.zip')).rejects.toThrow(/permitted size/i)
  })

  it('follows one allow-listed redirect and refuses a foreign one', async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('a.zip')) {
        return new Response(null, { status: 302, headers: { location: 'https://www.eda.cn/b.zip' } })
      }
      return new Response('zip', { status: 200 })
    }) as unknown as typeof fetch
    await expect(source(fetchImpl).fetch('https://www.eda.cn/a.zip')).resolves.toBeDefined()

    const evil = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('a.zip')) {
        return new Response(null, { status: 302, headers: { location: 'https://evil.example/b.zip' } })
      }
      return new Response('zip', { status: 200 })
    }) as unknown as typeof fetch
    await expect(source(evil).fetch('https://www.eda.cn/a.zip')).rejects.toThrow(/approved storage host/i)
  })
})

describe('artifact verification', () => {
  const bytes = pluginZip({ name: '@fixture/plugin', version: '1.0.0' })
  const digest = createHash('sha512').update(bytes).digest('hex')

  it('accepts a matching digest and consistent manifest', async () => {
    const verified = await verifyArtifact({
      url: 'https://www.eda.cn/a.zip',
      expectedSha512: digest,
      expectedSize: bytes.length,
      claim: { name: '@fixture/plugin', version: '1.0.0' },
      source: createStubArtifactSource({ 'https://www.eda.cn/a.zip': bytes }),
      limits: LIMITS,
    })
    expect(verified.sha512).toBe(digest)
    expect(verified.manifest.name).toBe('@fixture/plugin')
  })

  it('refuses a digest mismatch', async () => {
    await expect(
      verifyArtifact({
        url: 'https://www.eda.cn/a.zip',
        expectedSha512: sha512Of(Buffer.from('other')),
        claim: { name: '@fixture/plugin', version: '1.0.0' },
        source: createStubArtifactSource({ 'https://www.eda.cn/a.zip': bytes }),
        limits: LIMITS,
      }),
    ).rejects.toBeInstanceOf(AppError)
  })

  it('refuses a size mismatch', async () => {
    await expect(
      verifyArtifact({
        url: 'https://www.eda.cn/a.zip',
        expectedSha512: digest,
        expectedSize: bytes.length + 1,
        claim: { name: '@fixture/plugin', version: '1.0.0' },
        source: createStubArtifactSource({ 'https://www.eda.cn/a.zip': bytes }),
        limits: LIMITS,
      }),
    ).rejects.toThrow(/size does not match/i)
  })

  it('refuses an artifact whose manifest disagrees with the submission', async () => {
    await expect(
      verifyArtifact({
        url: 'https://www.eda.cn/a.zip',
        expectedSha512: digest,
        claim: { name: '@fixture/plugin', version: '9.9.9' },
        source: createStubArtifactSource({ 'https://www.eda.cn/a.zip': bytes }),
        limits: LIMITS,
      }),
    ).rejects.toThrow(/version does not match/i)
  })

  it('refuses a missing artifact', async () => {
    await expect(
      verifyArtifact({
        url: 'https://www.eda.cn/missing.zip',
        expectedSha512: digest,
        claim: { name: '@fixture/plugin', version: '1.0.0' },
        source: createStubArtifactSource({}),
        limits: LIMITS,
      }),
    ).rejects.toThrow(/not available/i)
  })
})
