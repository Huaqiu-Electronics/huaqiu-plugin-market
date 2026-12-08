/**
 * Artifact verification: the one place a submitted ZIP becomes trusted facts.
 *
 * The order matters and is enforced by the pipeline itself — size, then digest,
 * then structure, then manifest. Nothing is persisted until every step passed,
 * and nothing is extracted to disk at any point (spec §5, §9).
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { artifactMismatch } from '@/lib/errors'
import { readManifest, assertManifestMatches, type PluginManifest, type ManifestClaim } from './manifest'
import { inspectZip, type ZipInspection, type ZipLimits } from './zip'

/** Where artifact bytes come from. Datastream today, anything else tomorrow. */
export interface ArtifactSource {
  readonly name: string
  /** Fetch the artifact bytes for an approved URL. Must enforce its own transport limits. */
  fetch(url: string): Promise<{ bytes: Buffer; contentType?: string }>
}

export interface ArtifactLimits extends ZipLimits {
  readonly maxBytes: number
}

export interface VerifiedArtifact {
  readonly sha512: string
  readonly size: number
  readonly manifest: PluginManifest
  readonly inspection: ZipInspection
}

/** SHA-512 of a buffer as lowercase hex. */
export function sha512Of(bytes: Buffer): string {
  return createHash('sha512').update(bytes).digest('hex')
}

/** Constant-time digest comparison; length differences are a mismatch, not an error. */
export function digestsMatch(actual: string, expected: string): boolean {
  const left = Buffer.from(actual.toLowerCase(), 'utf8')
  const right = Buffer.from(expected.toLowerCase(), 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export interface VerifyArtifactInput {
  readonly url: string
  readonly expectedSha512: string
  readonly expectedSize?: number
  readonly claim: ManifestClaim
  readonly source: ArtifactSource
  readonly limits: ArtifactLimits
}

/**
 * Fetch, verify and inspect one artifact.
 *
 * @throws AppError `artifact_mismatch` when the bytes disagree with the submitted
 * digest or size, `unsupported_artifact` for a structural refusal.
 */
export async function verifyArtifact(input: VerifyArtifactInput): Promise<VerifiedArtifact> {
  const { bytes } = await input.source.fetch(input.url)
  if (bytes.length === 0) throw artifactMismatch('the artifact is empty')
  if (bytes.length > input.limits.maxBytes) {
    throw artifactMismatch('the artifact exceeds the permitted size', {
      size: bytes.length,
      limit: input.limits.maxBytes,
    })
  }
  if (input.expectedSize !== undefined && input.expectedSize !== bytes.length) {
    throw artifactMismatch('the artifact size does not match the submission', {
      actual: bytes.length,
      submitted: input.expectedSize,
    })
  }

  const actual = sha512Of(bytes)
  if (!digestsMatch(actual, input.expectedSha512)) {
    throw artifactMismatch('the artifact digest does not match the submitted SHA-512')
  }

  const inspection = inspectZip(bytes, input.limits)
  const manifest = readManifest(bytes, inspection)
  assertManifestMatches(manifest, input.claim)
  return { sha512: actual, size: bytes.length, manifest, inspection }
}
