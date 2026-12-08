/**
 * Datastream adapter.
 *
 * Datastream is the Huaqiu artifact-storage service (`POST
 * https://www.eda.cn/openapi/datastream/upload`, the endpoint the DSH Host
 * uploads to). The marketplace only ever *reads* from it, and only through
 * {@link ArtifactSource}, so replacing the provider later means writing one new
 * adapter rather than touching catalog, submission or review logic (spec §2).
 *
 * The transport itself lives in `modules/distribution/allowlist.ts` because its
 * policy — scheme, host allow-list, DNS, size and timeout — is a distribution
 * rule, not a storage-provider detail. This module is the seam: it decides which
 * adapter a deployment gets and exposes it under the storage name.
 */
import { createHttpArtifactSource, createStubArtifactSource } from '@/modules/distribution/allowlist'
import type { ArtifactSource } from '@/modules/distribution/artifact'
import type { Config } from '@/lib/config'

export interface DatastreamOptions {
  readonly allowedHosts: readonly string[]
  readonly maxBytes: number
  readonly timeoutMs: number
  readonly fetchImpl?: typeof fetch
  readonly resolveHost?: (host: string) => Promise<readonly string[]>
}

/** The production adapter: reads artifacts from the approved storage hosts. */
export function createDatastreamSource(options: DatastreamOptions): ArtifactSource {
  return createHttpArtifactSource(options)
}

/**
 * The offline adapter: serves pre-registered archives. Used by the test suite and
 * by a deployment that explicitly asks for it, where it refuses every URL instead
 * of pretending an upload happened.
 */
export function createOfflineDatastreamSource(
  archives: ReadonlyMap<string, Buffer> = new Map(),
): ArtifactSource {
  return createStubArtifactSource(archives)
}

/**
 * Choose the adapter for a deployment.
 *
 * This reads `ARTIFACT_SOURCE` and nothing else. It used to be keyed on
 * `DATABASE_URL`, which conflated two unrelated decisions: verifying an artifact
 * is an HTTP read of a public URL and needs no database at all, while the
 * database decides whether a *submission* survives a restart. The conflation
 * made a checkout without PostgreSQL refuse every real artifact with "not
 * available from the stub source" — a refusal that named an internal adapter and
 * told an honest publisher nothing.
 */
export function datastreamSourceFor(config: Config): ArtifactSource {
  if (config.artifactSource === 'offline') {
    return createOfflineDatastreamSource()
  }
  return createDatastreamSource({
    allowedHosts: config.artifactAllowedHosts,
    maxBytes: config.artifactMaxBytes,
    timeoutMs: config.artifactFetchTimeoutMs,
  })
}
