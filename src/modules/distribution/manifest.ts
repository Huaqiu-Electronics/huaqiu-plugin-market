/**
 * Plugin manifest validation for a submitted artifact.
 *
 * Two distinct questions, both answered from the bytes rather than the client's
 * claims: "is this a distributable DSH plugin package?" and "does it agree with
 * what was submitted?" A mismatch is a refusal, never a warning — an artifact
 * whose `package.json` says `1.0.0` when the submission says `1.1.0` would
 * install under the wrong identity.
 */
import { unsupportedArtifact } from '@/lib/errors'
import { isValidRange, parseVersion, satisfies } from '@/lib/semver'
import { entryAt, readEntryData, type ZipInspection } from './zip'

/** The subset of `package.json` a marketplace decision depends on. */
export interface PluginManifest {
  readonly name: string
  readonly version: string
  readonly description?: string
  readonly main?: string
  readonly bundlePatch?: string
  readonly enginesDsh?: string
  readonly peerDependencies: Readonly<Record<string, string>>
  /** The complete parsed manifest, kept as the version snapshot (spec §4). */
  readonly raw: Record<string, unknown>
}

const MAX_MANIFEST_BYTES = 256 * 1024

/** Paths that must never appear in a distributable package. */
const DENIED_ENTRY = [
  { pattern: /(^|\/)node_modules(\/|$)/i, reason: 'contains node_modules' },
  { pattern: /(^|\/)\.git(\/|$)/i, reason: 'contains a git directory' },
  { pattern: /(^|\/)\.env(\.[^/]*)?$/i, reason: 'contains an environment file' },
  // A package directory accumulates these; each can carry a registry token.
  { pattern: /(^|\/)\.(?:npmrc|yarnrc|netrc)$/i, reason: 'contains a credential file' },
  { pattern: /(^|\/)\.plugin-manager(\/|$)/i, reason: 'contains DSH manager state' },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read and validate the package manifest inside an inspected archive.
 *
 * @param bytes - the archive bytes (for inflating the manifest entry).
 * @param inspection - the validated central directory.
 * @returns the manifest facts a decision depends on.
 * @throws AppError `unsupported_artifact` when the package is not distributable.
 */
export function readManifest(bytes: Buffer, inspection: ZipInspection): PluginManifest {
  const entry = entryAt(inspection, 'package.json')
  if (entry === undefined) {
    throw unsupportedArtifact('the artifact does not contain package.json at the package root')
  }
  if (entry.size > MAX_MANIFEST_BYTES) throw unsupportedArtifact('package.json is implausibly large')

  const text = readEntryData(bytes, entry).toString('utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw unsupportedArtifact('package.json is not valid JSON')
  }
  if (!isRecord(parsed)) throw unsupportedArtifact('package.json must be a JSON object')

  const name = parsed.name
  const version = parsed.version
  if (typeof name !== 'string' || name === '') throw unsupportedArtifact('package.json has no package name')
  if (typeof version !== 'string' || parseVersion(version) === null) {
    throw unsupportedArtifact('package.json has no valid SemVer version')
  }

  for (const denied of DENIED_ENTRY) {
    const match = inspection.entries.find((candidate) => !candidate.isDirectory && denied.pattern.test(candidate.path))
    if (match !== undefined) {
      throw unsupportedArtifact(`the artifact is not a distributable package: it ${denied.reason}`, { entry: match.path })
    }
  }

  const dsh = isRecord(parsed.dsh) ? parsed.dsh : undefined
  const bundle = dsh !== undefined && isRecord(dsh.bundle) ? dsh.bundle : undefined
  const bundlePatch = bundle !== undefined && typeof bundle.patch === 'string' ? bundle.patch : undefined
  if (bundlePatch !== undefined) {
    const patchEntry = entryAt(inspection, bundlePatch.replace(/^\.\//, ''))
    if (patchEntry === undefined) {
      throw unsupportedArtifact('the declared DSH bundle patch is missing from the artifact', {
        patch: bundlePatch,
      })
    }
  }

  const main = typeof parsed.main === 'string' ? parsed.main : undefined
  if (main !== undefined) {
    const mainEntry = entryAt(inspection, main.replace(/^\.\//, ''))
    if (mainEntry === undefined) {
      throw unsupportedArtifact('the declared entry point is missing from the artifact', { main })
    }
  }

  const engines = isRecord(parsed.engines) ? parsed.engines : undefined
  const enginesDsh = engines !== undefined && typeof engines.dsh === 'string' ? engines.dsh : undefined
  if (enginesDsh !== undefined && !isValidRange(enginesDsh)) {
    throw unsupportedArtifact('package.json declares an unparsable engines.dsh range', { range: enginesDsh })
  }

  const peer = isRecord(parsed.peerDependencies) ? parsed.peerDependencies : {}
  const peerDependencies: Record<string, string> = {}
  for (const [dependency, range] of Object.entries(peer)) {
    if (typeof range === 'string') peerDependencies[dependency] = range
  }

  return {
    name,
    version,
    ...(typeof parsed.description === 'string' ? { description: parsed.description } : {}),
    ...(main === undefined ? {} : { main }),
    ...(bundlePatch === undefined ? {} : { bundlePatch }),
    ...(enginesDsh === undefined ? {} : { enginesDsh }),
    peerDependencies,
    raw: parsed,
  }
}

/** What the submission claims about the artifact it uploaded. */
export interface ManifestClaim {
  readonly name: string
  readonly version: string
  readonly compatibilityDsh?: string | undefined
}

/**
 * Refuse an artifact that does not describe the submission it arrived with.
 *
 * @throws AppError `unsupported_artifact` naming the field that disagrees.
 */
export function assertManifestMatches(manifest: PluginManifest, claim: ManifestClaim): void {
  if (manifest.name !== claim.name) {
    throw unsupportedArtifact('the artifact package name does not match the submission', {
      manifestName: manifest.name,
      submittedName: claim.name,
    })
  }
  if (manifest.version !== claim.version) {
    throw unsupportedArtifact('the artifact version does not match the submission', {
      manifestVersion: manifest.version,
      submittedVersion: claim.version,
    })
  }
  if (claim.compatibilityDsh !== undefined && manifest.enginesDsh !== undefined
    && claim.compatibilityDsh !== manifest.enginesDsh) {
    throw unsupportedArtifact('the declared DSH compatibility disagrees with the artifact manifest', {
      submitted: claim.compatibilityDsh,
      manifest: manifest.enginesDsh,
    })
  }
  // A submitted range must at least be a range — never a bare claim.
  if (claim.compatibilityDsh !== undefined && !isValidRange(claim.compatibilityDsh)) {
    throw unsupportedArtifact('the submission declares an unparsable DSH compatibility range', {
      range: claim.compatibilityDsh,
    })
  }
}

/** Whether a declared DSH version satisfies the manifest's requirement. */
export function isCompatibleWith(manifest: PluginManifest, dshVersion: string): boolean {
  return manifest.enginesDsh === undefined ? true : satisfies(dshVersion, manifest.enginesDsh)
}
