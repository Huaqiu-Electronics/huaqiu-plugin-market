/**
 * Artifact verification pipeline (shared by upload inspection and submission).
 *
 * ```
 * bytes → size → ZIP central directory → huaqiu-market.json
 *       → dispatch (plugin | skill) → agreement with submission claims
 * ```
 *
 * Nothing is extracted to disk; the archive is authoritative and every
 * identity/version claim is re-read from its entries.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import {
  PACKAGE_NAME_PATTERN,
  SKILL_NAME_PATTERN,
  semverSchema,
  type ArtifactType,
  type Compatibility,
} from '@/contracts'
import { artifactMismatch, unsupportedArtifact } from '@/lib/errors'
import { isValidRange, parseVersion } from '@/lib/semver'
import { entryAt, inspectZip, normalizeZipPath, readEntryData, type ZipEntry, type ZipLimits } from './zip'

export interface ArchiveLimits extends ZipLimits {
  readonly maxBytes: number
}

export interface MarketMetadata {
  readonly schemaVersion: 1
  readonly type: ArtifactType
  readonly name: string
  readonly version: string
}

export interface VerifiedArtifact {
  readonly type: ArtifactType
  readonly name: string
  readonly version: string
  /** Standard manifest snapshot: plugin `package.json` or skill frontmatter. */
  readonly manifest: Record<string, unknown>
  readonly market: MarketMetadata
  readonly compatibility: Compatibility
  readonly sha512: string
  readonly size: number
  readonly files: readonly string[]
}

export interface ArtifactClaim {
  readonly type?: ArtifactType
  readonly name?: string
  readonly version?: string
  /** The client's manifest snapshot claim; only identity fields are compared. */
  readonly manifest?: Readonly<Record<string, unknown>>
}

export function sha512Of(bytes: Buffer): string {
  return createHash('sha512').update(bytes).digest('hex')
}

export function digestsMatch(actual: string, expected: string): boolean {
  const left = Buffer.from(actual.toLowerCase(), 'utf8')
  const right = Buffer.from(expected.toLowerCase(), 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

const MAX_MANIFEST_BYTES = 256 * 1024
const MAX_MARKET_BYTES = 16 * 1024

/** Paths that must never appear in a distributable plugin package. */
const DENIED_ENTRY = [
  { pattern: /(^|\/)node_modules(\/|$)/i, reason: 'contains node_modules' },
  { pattern: /(^|\/)\.git(\/|$)/i, reason: 'contains a git directory' },
  { pattern: /(^|\/)\.env(\.[^/]*)?$/i, reason: 'contains an environment file' },
  { pattern: /(^|\/)\.(?:npmrc|yarnrc|netrc)$/i, reason: 'contains a credential file' },
  { pattern: /(^|\/)\.plugin-manager(\/|$)/i, reason: 'contains DSH manager state' },
]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Where the archive root sits: `huaqiu-market.json` is at the top or in one wrapper dir. */
function locateRoot(entries: readonly ZipEntry[]): string {
  const files = entries.filter((entry) => !entry.isDirectory)
  const markets = files.filter((entry) => entry.path === 'huaqiu-market.json' || entry.path.endsWith('/huaqiu-market.json'))
  if (markets.length === 0) throw unsupportedArtifact('the archive does not contain huaqiu-market.json')
  if (markets.length > 1) throw unsupportedArtifact('the archive contains more than one huaqiu-market.json')
  const marketPath = markets[0]!.path
  const root = marketPath === 'huaqiu-market.json' ? '' : marketPath.slice(0, -'/huaqiu-market.json'.length)
  if (root.includes('/')) throw unsupportedArtifact('huaqiu-market.json is nested more than one directory deep')
  if (root !== '') {
    const outside = files.find((entry) => !entry.path.startsWith(`${root}/`))
    if (outside !== undefined) {
      throw unsupportedArtifact('the archive contains entries outside the package root', { entry: outside.path, root })
    }
  }
  return root
}

function parseMarket(bytes: Buffer, entries: readonly ZipEntry[], root: string): MarketMetadata {
  const entry = entryAt(entries, root === '' ? 'huaqiu-market.json' : `${root}/huaqiu-market.json`)
  if (entry === undefined) throw unsupportedArtifact('the archive does not contain huaqiu-market.json')
  if (entry.size > MAX_MARKET_BYTES) throw unsupportedArtifact('huaqiu-market.json is implausibly large')
  let parsed: unknown
  try {
    parsed = JSON.parse(readEntryData(bytes, entry).toString('utf8'))
  } catch {
    throw unsupportedArtifact('huaqiu-market.json is not valid JSON')
  }
  if (!isRecord(parsed)) throw unsupportedArtifact('huaqiu-market.json must be a JSON object')
  if (parsed.schemaVersion !== 1) {
    throw unsupportedArtifact('huaqiu-market.json must declare schemaVersion 1', { schemaVersion: parsed.schemaVersion })
  }
  const type = parsed.type
  if (type !== 'plugin' && type !== 'skill') {
    throw unsupportedArtifact('huaqiu-market.json must declare type "plugin" or "skill"')
  }
  const name = parsed.name
  if (typeof name !== 'string' || name === '') throw unsupportedArtifact('huaqiu-market.json must declare a name')
  const version = parsed.version
  if (typeof version !== 'string' || version === '') throw unsupportedArtifact('huaqiu-market.json must declare a version')
  const parsedVersion = semverSchema.safeParse(version)
  if (!parsedVersion.success) {
    throw unsupportedArtifact('huaqiu-market.json declares an invalid SemVer version', { version })
  }
  return { schemaVersion: 1, type, name, version: parsedVersion.data }
}

interface PluginFacts {
  readonly manifest: Record<string, unknown>
  readonly compatibility: Compatibility
}

function verifyPlugin(bytes: Buffer, entries: readonly ZipEntry[], root: string, market: MarketMetadata): PluginFacts {
  if (market.type !== 'plugin') throw unsupportedArtifact('the archive metadata disagrees with its type')
  if (!PACKAGE_NAME_PATTERN.test(market.name) || market.name.length > 214) {
    throw unsupportedArtifact('huaqiu-market.json declares an invalid plugin name', { name: market.name })
  }
  const rel = (path: string): string => (root === '' ? path : `${root}/${path}`)
  const files = entries.filter((entry) => !entry.isDirectory)

  for (const denied of DENIED_ENTRY) {
    const match = files.find((entry) => denied.pattern.test(entry.path))
    if (match !== undefined) {
      throw unsupportedArtifact(`the artifact is not a distributable package: it ${denied.reason}`, { entry: match.path })
    }
  }

  const manifestEntry = entryAt(entries, rel('package.json'))
  if (manifestEntry === undefined) throw unsupportedArtifact('the artifact does not contain package.json at the package root')
  if (manifestEntry.size > MAX_MANIFEST_BYTES) throw unsupportedArtifact('package.json is implausibly large')
  let parsed: unknown
  try {
    parsed = JSON.parse(readEntryData(bytes, manifestEntry).toString('utf8'))
  } catch {
    throw unsupportedArtifact('package.json is not valid JSON')
  }
  if (!isRecord(parsed)) throw unsupportedArtifact('package.json must be a JSON object')

  const name = parsed.name
  const version = parsed.version
  if (typeof name !== 'string' || name === '' || !PACKAGE_NAME_PATTERN.test(name)) {
    throw unsupportedArtifact('package.json has no valid package name')
  }
  if (typeof version !== 'string' || parseVersion(version) === null) {
    throw unsupportedArtifact('package.json has no valid SemVer version')
  }
  if (name !== market.name) {
    throw unsupportedArtifact('the artifact package name does not match huaqiu-market.json', {
      manifestName: name,
      marketplaceName: market.name,
    })
  }
  if (version !== market.version) {
    throw unsupportedArtifact('the artifact version does not match huaqiu-market.json', {
      manifestVersion: version,
      marketplaceVersion: market.version,
    })
  }

  const dsh = isRecord(parsed.dsh) ? parsed.dsh : undefined
  const bundle = dsh !== undefined && isRecord(dsh.bundle) ? dsh.bundle : undefined
  const bundlePatch = bundle !== undefined && typeof bundle.patch === 'string' ? bundle.patch : undefined
  if (bundlePatch !== undefined) {
    const patchPath = normalizeZipPath(bundlePatch)
    if (entryAt(entries, rel(patchPath)) === undefined) {
      throw unsupportedArtifact('the declared DSH bundle patch is missing from the artifact', { patch: bundlePatch })
    }
  }
  const main = typeof parsed.main === 'string' ? parsed.main : undefined
  if (main !== undefined && main.trim() !== '') {
    const mainPath = normalizeZipPath(main)
    if (entryAt(entries, rel(mainPath)) === undefined) {
      throw unsupportedArtifact('the declared entry point is missing from the artifact', { main })
    }
  }
  const engines = isRecord(parsed.engines) ? parsed.engines : undefined
  const enginesDsh = engines !== undefined && typeof engines.dsh === 'string' ? engines.dsh : undefined
  if (enginesDsh !== undefined && !isValidRange(enginesDsh)) {
    throw unsupportedArtifact('package.json declares an unparsable engines.dsh range', { range: enginesDsh })
  }

  // Exactly one package root: package.json may exist only at the package root.
  const rootManifest = root === '' ? 'package.json' : `${root}/package.json`
  const extraManifest = files.find(
    (entry) =>
      entry.path !== rootManifest &&
      (entry.path === 'package.json' || entry.path.endsWith('/package.json')),
  )
  if (extraManifest !== undefined) {
    throw unsupportedArtifact('the archive contains more than one package root', {
      entry: extraManifest.path,
      root: root === '' ? '.' : root,
    })
  }

  return {
    manifest: parsed,
    compatibility: enginesDsh === undefined ? {} : { dsh: enginesDsh },
  }
}

/** Parse the small YAML frontmatter subset DSH skill files use. */
export function parseSkillFrontmatter(text: string): Record<string, unknown> | null {
  const normalized = text.replace(/^\uFEFF/, '')
  const lines = normalized.split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return null
  let end = -1
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.trim() === '---') {
      end = index
      break
    }
  }
  if (end === -1) return null

  const result: Record<string, unknown> = {}
  const body = lines.slice(1, end)
  let index = 0
  while (index < body.length) {
    const line = body[index]!
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      index += 1
      continue
    }
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (match === null) return null
    const key = match[1]!
    const rest = match[2]!.trim()
    index += 1
    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
      const fold = rest.startsWith('>')
      const collected: string[] = []
      while (index < body.length && (/^\s+/.test(body[index]!) || body[index]!.trim() === '')) {
        collected.push(body[index]!.replace(/^\s+/, ''))
        index += 1
      }
      result[key] = fold ? collected.join(' ').trim() : collected.join('\n').trim()
      continue
    }
    if (rest === '') {
      // A nested mapping (e.g. `metadata:`) until the next top-level key.
      const nested: Record<string, unknown> = {}
      let any = false
      while (index < body.length && /^\s+/.test(body[index]!) && body[index]!.trim() !== '') {
        const inner = /^\s+([A-Za-z0-9_-]+):\s*(.*)$/.exec(body[index]!)
        if (inner === null) return null
        nested[inner[1]!] = scalar(inner[2]!.trim())
        any = true
        index += 1
      }
      result[key] = any ? nested : null
      continue
    }
    result[key] = scalar(rest)
  }
  return result
}

function scalar(value: string): unknown {
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null' || value === '~') return null
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value)
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    const inner = value.slice(1, -1)
    return value.startsWith('"') ? inner.replace(/\\(["\\])/g, '$1') : inner.replace(/''/g, "'")
  }
  return value
}

function verifySkill(bytes: Buffer, entries: readonly ZipEntry[], root: string, market: MarketMetadata): Record<string, unknown> {
  if (!SKILL_NAME_PATTERN.test(market.name)) {
    throw unsupportedArtifact('huaqiu-market.json declares an invalid skill name', { name: market.name })
  }
  const rel = (path: string): string => (root === '' ? path : `${root}/${path}`)
  const files = entries.filter((entry) => !entry.isDirectory)

  // Top-level content besides huaqiu-market.json must be exactly one `<name>/` directory.
  const prefix = root === '' ? '' : `${root}/`
  const marketPath = `${prefix}huaqiu-market.json`
  const topLevel = new Set<string>()
  for (const entry of files) {
    if (entry.path === marketPath) continue
    if (!entry.path.startsWith(prefix)) throw unsupportedArtifact('the archive contains entries outside the package root')
    const rest = entry.path.slice(prefix.length)
    const segments = rest.split('/')
    if (segments.length < 2) {
      throw unsupportedArtifact('the skill archive contains an unexpected top-level file', { entry: rest })
    }
    topLevel.add(segments[0]!)
  }
  if (topLevel.size === 0) throw unsupportedArtifact('the skill archive contains no skill directory or SKILL.md')
  if (topLevel.size > 1) {
    throw unsupportedArtifact('the skill archive must contain exactly one top-level skill directory', {
      directories: [...topLevel].sort(),
    })
  }
  const directory = [...topLevel][0]!
  if (directory !== market.name) {
    throw unsupportedArtifact('the skill directory name does not match huaqiu-market.json', {
      directory,
      name: market.name,
    })
  }
  if (!SKILL_NAME_PATTERN.test(directory)) {
    throw unsupportedArtifact('the skill directory is not a kebab-case skill name', { directory })
  }

  const skillFile = entryAt(entries, `${prefix}${directory}/SKILL.md`)
  if (skillFile === undefined) {
    throw unsupportedArtifact('the skill directory does not contain SKILL.md at its root', { directory })
  }
  if (skillFile.size > MAX_MANIFEST_BYTES) throw unsupportedArtifact('SKILL.md is implausibly large')
  const text = readEntryData(bytes, skillFile).toString('utf8')
  const frontmatter = parseSkillFrontmatter(text)
  if (frontmatter === null) throw unsupportedArtifact('SKILL.md has no valid YAML frontmatter')

  const name = frontmatter.name
  if (typeof name !== 'string' || name === '') throw unsupportedArtifact('SKILL.md frontmatter has no name')
  if (name !== directory || name !== market.name) {
    throw unsupportedArtifact('the SKILL.md name does not match the skill directory and huaqiu-market.json', {
      frontmatterName: name,
      directory,
      marketplaceName: market.name,
    })
  }
  const description = frontmatter.description
  if (typeof description !== 'string' || description.trim() === '') {
    throw unsupportedArtifact('SKILL.md frontmatter has no description')
  }
  for (const flag of ['disable-model-invocation', 'user-invocable'] as const) {
    if (frontmatter[flag] !== undefined && typeof frontmatter[flag] !== 'boolean') {
      throw unsupportedArtifact(`SKILL.md frontmatter field ${flag} must be a boolean`, { field: flag })
    }
  }
  if (frontmatter.whenToUse !== undefined && typeof frontmatter.whenToUse !== 'string') {
    throw unsupportedArtifact('SKILL.md frontmatter field whenToUse must be a string')
  }
  if (frontmatter.metadata !== undefined && frontmatter.metadata !== null && !isRecord(frontmatter.metadata)) {
    throw unsupportedArtifact('SKILL.md frontmatter field metadata must be a mapping')
  }

  return { ...frontmatter, directory }
}

export interface VerifyArtifactInput {
  readonly bytes: Buffer
  readonly limits: ArchiveLimits
  readonly claim?: ArtifactClaim
}

/**
 * Verify uploaded bytes into trusted artifact facts.
 *
 * @throws AppError `artifact_mismatch` for empty/oversize archives,
 *   `unsupported_artifact` for every structural or identity refusal.
 */
export function verifyArtifact(input: VerifyArtifactInput): VerifiedArtifact {
  const { bytes, limits } = input
  if (bytes.length === 0) throw artifactMismatch('the artifact is empty')
  if (bytes.length > limits.maxBytes) {
    throw artifactMismatch('the artifact exceeds the permitted size', { size: bytes.length, limit: limits.maxBytes })
  }

  const inspection = inspectZip(bytes, limits)
  const root = locateRoot(inspection.entries)
  const market = parseMarket(bytes, inspection.entries, root)
  const files = inspection.entries.filter((entry) => !entry.isDirectory).map((entry) => entry.path)

  let manifest: Record<string, unknown>
  let compatibility: Compatibility
  if (market.type === 'plugin') {
    const facts = verifyPlugin(bytes, inspection.entries, root, market)
    manifest = facts.manifest
    compatibility = facts.compatibility
  } else {
    manifest = verifySkill(bytes, inspection.entries, root, market)
    compatibility = {}
  }

  const claim = input.claim
  if (claim !== undefined) {
    if (claim.type !== undefined && claim.type !== market.type) {
      throw unsupportedArtifact('the artifact type does not match the submission', {
        artifactType: market.type,
        submittedType: claim.type,
      })
    }
    if (claim.name !== undefined && claim.name !== market.name) {
      throw unsupportedArtifact('the artifact name does not match the submission', {
        artifactName: market.name,
        submittedName: claim.name,
      })
    }
    if (claim.version !== undefined && claim.version !== market.version) {
      throw unsupportedArtifact('the artifact version does not match the submission', {
        artifactVersion: market.version,
        submittedVersion: claim.version,
      })
    }
    if (claim.manifest !== undefined) assertManifestClaim(claim.manifest, manifest, market)
  }

  return {
    type: market.type,
    name: market.name,
    version: market.version,
    manifest,
    market,
    compatibility,
    sha512: sha512Of(bytes),
    size: bytes.length,
    files,
  }
}

/**
 * The client's manifest snapshot must agree with the archive on identity fields.
 *
 * Only fields the client sent are compared; the archive is authoritative.
 */
function assertManifestClaim(
  claim: Readonly<Record<string, unknown>>,
  manifest: Record<string, unknown>,
  market: MarketMetadata,
): void {
  if (typeof claim.name === 'string' && claim.name !== market.name) {
    throw unsupportedArtifact('the submitted manifest name disagrees with the artifact', {
      manifestName: claim.name,
      artifactName: market.name,
    })
  }
  if (market.type === 'plugin' && typeof claim.version === 'string' && claim.version !== market.version) {
    throw unsupportedArtifact('the submitted manifest version disagrees with the artifact', {
      manifestVersion: claim.version,
      artifactVersion: market.version,
    })
  }
  if (
    market.type === 'skill'
    && typeof claim.description === 'string'
    && typeof manifest.description === 'string'
    && claim.description.trim() !== manifest.description.trim()
  ) {
    throw unsupportedArtifact('the submitted skill description disagrees with SKILL.md')
  }
}
