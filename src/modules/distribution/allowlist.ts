/**
 * Artifact host policy and the HTTP artifact source.
 *
 * A submission names a URL; the marketplace fetches it. That is an SSRF sink by
 * construction, so the policy is deny-by-default and has four independent
 * gates: scheme, host allow-list, no credentials in the URL, and a DNS check
 * that refuses loopback/private/link-local targets even when the host name is on
 * the list (a poisoned DNS answer must not turn `www.eda.cn` into 127.0.0.1).
 */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { unsupportedArtifact } from '@/lib/errors'
import type { ArtifactSource } from './artifact'

export interface ArtifactPolicy {
  readonly allowedHosts: readonly string[]
  readonly maxBytes: number
  readonly timeoutMs: number
  readonly maxRedirects?: number
}

/** True for an IPv4/IPv6 literal that must never be fetched. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number, number, number]
    if (a === 10 || a === 127 || a === 0) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a >= 224) return true
    return false
  }
  if (family === 6) {
    const normalized = address.toLowerCase()
    if (normalized === '::1' || normalized === '::') return true
    if (normalized.startsWith('fe80') || normalized.startsWith('fc') || normalized.startsWith('fd')) return true
    if (normalized.startsWith('::ffff:')) return isPrivateAddress(normalized.slice('::ffff:'.length))
    return false
  }
  return true
}

/**
 * Whether `host` matches an allow-list entry: exactly, or as a `*.suffix`
 * entry, which covers every subdomain but not the bare suffix itself.
 *
 * The wildcard exists because a storage service names the host that actually
 * serves the bytes, and that is routinely a dedicated one (`file.eda.cn`), not
 * the site the API lives on. It sits on top of — not instead of — the DNS gate
 * below, so a name that resolves to a private address is still refused.
 *
 * @param host - the hostname from the artifact URL (lower-case).
 * @param allowedHosts - configured entries, exact or `*.suffix`.
 */
export function hostAllowed(host: string, allowedHosts: readonly string[]): boolean {
  const target = host.toLowerCase()
  return allowedHosts.some((entry) => {
    const pattern = entry.trim().toLowerCase()
    if (pattern === '') return false
    if (pattern === target) return true
    if (!pattern.startsWith('*.')) return false
    const suffix = pattern.slice(1)
    return target.endsWith(suffix) && target.length > suffix.length
  })
}

/**
 * Validate an artifact URL against the policy.
 *
 * @param value - the submitted URL.
 * @param policy - the host allow-list.
 * @returns the parsed URL.
 * @throws AppError `unsupported_artifact` for any refusal.
 */
export function assertArtifactUrl(value: string, policy: Pick<ArtifactPolicy, 'allowedHosts'>): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw unsupportedArtifact('the artifact URL is not a valid URL')
  }
  if (url.protocol !== 'https:') throw unsupportedArtifact('the artifact URL must use HTTPS')
  if (url.username !== '' || url.password !== '') {
    throw unsupportedArtifact('the artifact URL must not embed credentials')
  }
  if (url.port !== '' && url.port !== '443') {
    throw unsupportedArtifact('the artifact URL must use the default HTTPS port')
  }
  const host = url.hostname.toLowerCase()
  if (!hostAllowed(host, policy.allowedHosts)) {
    throw unsupportedArtifact('the artifact URL host is not an approved storage host', {
      host,
      allowedHosts: policy.allowedHosts.join(','),
    })
  }
  if (isIP(host) !== 0) throw unsupportedArtifact('the artifact URL must name a host, not an address')
  return url
}

/**
 * Refuse a host that resolves to a private address.
 *
 * @param hostname - the already-allow-listed host.
 * @param resolve - injectable DNS lookup for tests.
 */
export async function assertPublicHost(
  hostname: string,
  resolve: (host: string) => Promise<readonly string[]> = async (host) => {
    const records = await lookup(host, { all: true, verbatim: true })
    return records.map((record) => record.address)
  },
): Promise<void> {
  const addresses = await resolve(hostname)
  if (addresses.length === 0) throw unsupportedArtifact('the artifact host did not resolve', { host: hostname })
  const blocked = addresses.find((address) => isPrivateAddress(address))
  if (blocked !== undefined) {
    throw unsupportedArtifact('the artifact host resolves to a private address', { host: hostname })
  }
}

export interface HttpArtifactSourceOptions extends ArtifactPolicy {
  readonly fetchImpl?: typeof fetch
  readonly resolveHost?: (host: string) => Promise<readonly string[]>
}

/**
 * An artifact source that fetches from the real storage host under the policy.
 *
 * Size is enforced from the declared `content-length` AND while streaming, so a
 * server that lies about its length still cannot exceed the cap.
 */
export function createHttpArtifactSource(options: HttpArtifactSourceOptions): ArtifactSource {
  const doFetch = options.fetchImpl ?? globalThis.fetch
  const maxRedirects = options.maxRedirects ?? 2

  return {
    name: 'http',
    async fetch(url) {
      let current = assertArtifactUrl(url, options)
      for (let hop = 0; hop <= maxRedirects; hop += 1) {
        await assertPublicHost(current.hostname, options.resolveHost)
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), options.timeoutMs)
        let response: Response
        try {
          response = await doFetch(current.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
            headers: { accept: 'application/zip, application/octet-stream' },
          })
        } catch (error) {
          clearTimeout(timer)
          const timedOut = controller.signal.aborted
          throw unsupportedArtifact(
            timedOut ? 'the artifact download timed out' : 'the artifact could not be downloaded',
            { error: error instanceof Error ? error.message : String(error) },
          )
        } finally {
          clearTimeout(timer)
        }

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location')
          if (location === null) throw unsupportedArtifact('the artifact host redirected without a location')
          current = assertArtifactUrl(new URL(location, current).toString(), options)
          continue
        }
        if (!response.ok) {
          throw unsupportedArtifact('the artifact host refused the download', { status: response.status })
        }

        const declared = Number(response.headers.get('content-length') ?? '0')
        if (Number.isFinite(declared) && declared > options.maxBytes) {
          throw unsupportedArtifact('the artifact exceeds the permitted size', { declared, limit: options.maxBytes })
        }
        return { bytes: await readBounded(response, options.maxBytes) }
      }
      throw unsupportedArtifact('the artifact URL redirected too many times')
    },
  }
}

async function readBounded(response: Response, maxBytes: number): Promise<Buffer> {
  if (response.body === null) {
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > maxBytes) throw unsupportedArtifact('the artifact exceeds the permitted size')
    return buffer
  }
  const chunks: Buffer[] = []
  let total = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value === undefined) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw unsupportedArtifact('the artifact exceeds the permitted size', { limit: maxBytes })
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

/** A source that serves pre-built archives; used by the tests and the seed. */
export function createStubArtifactSource(archives: ReadonlyMap<string, Buffer> | Readonly<Record<string, Buffer>>): ArtifactSource {
  const table = archives instanceof Map ? archives : new Map(Object.entries(archives))
  return {
    name: 'stub',
    async fetch(url) {
      const bytes = table.get(url)
      if (bytes === undefined) {
        throw unsupportedArtifact('the artifact is not available from the stub source', { url })
      }
      return { bytes: Buffer.from(bytes) }
    },
  }
}
