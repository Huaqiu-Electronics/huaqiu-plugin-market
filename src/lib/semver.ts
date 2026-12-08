/**
 * Minimal SemVer comparison and range matching.
 *
 * The marketplace needs exactly two things from SemVer: order versions for the
 * catalog's "latest" and answer whether a version satisfies a declared range
 * (`engines.dsh` style). A dependency would do, but keeping the contract module
 * self-contained means the DSH plugin and the service can share the same
 * matcher — and therefore cannot disagree about what `^0.2.2-rc.1` means.
 *
 * Supported grammar: exact version, `*`, `^`, `~`, `>=`, `>`, `<=`, `<`, `=`,
 * and whitespace-separated conjunctions. Prereleases satisfy a range only when
 * the range names a prerelease of the same major.minor.patch, matching the
 * SemVer 2.0.0 reading npm uses.
 */

export interface ParsedVersion {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (string | number)[]
}

const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** Parse a strict SemVer 2.0.0 string, or return `null`. */
export function parseVersion(value: string): ParsedVersion | null {
  const match = VERSION_PATTERN.exec(value.trim())
  if (match === null) return null
  const [, major, minor, patch, prerelease] = match
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease:
      prerelease === undefined
        ? []
        : prerelease.split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part)),
  }
}

function comparePrerelease(
  a: readonly (string | number)[],
  b: readonly (string | number)[],
): number {
  if (a.length === 0 && b.length === 0) return 0
  // A release outranks any prerelease of the same version core.
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index]
    const right = b[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left === right) continue
    if (typeof left === 'number' && typeof right === 'number') return left < right ? -1 : 1
    // Numeric identifiers always sort below alphanumeric ones.
    if (typeof left === 'number') return -1
    if (typeof right === 'number') return 1
    return left < right ? -1 : 1
  }
  return 0
}

/** Order two versions; `null` when either is not a version. */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (left === null || right === null) return null
  return compareParsed(left, right)
}

function compareParsed(left: ParsedVersion, right: ParsedVersion): number {
  if (left.major !== right.major) return left.major < right.major ? -1 : 1
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1
  return comparePrerelease(left.prerelease, right.prerelease)
}

/** The highest version of a list, or `undefined` for an empty list. */
export function maxVersion<T extends { readonly version: string }>(
  versions: readonly T[],
): T | undefined {
  let best: T | undefined
  for (const candidate of versions) {
    if (best === undefined) {
      best = candidate
      continue
    }
    const order = compareVersions(candidate.version, best.version)
    if (order !== null && order > 0) best = candidate
  }
  return best
}

type Operator = '' | '=' | '^' | '~' | '>' | '>=' | '<' | '<='

interface Comparator {
  readonly operator: Operator
  readonly version: ParsedVersion
}

function compileComparator(token: string): Comparator | null {
  const trimmed = token.trim()
  if (trimmed === '' || trimmed === '*' || trimmed === 'x') {
    return { operator: '>=', version: { major: 0, minor: 0, patch: 0, prerelease: [] } }
  }
  const match = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(trimmed)
  if (match === null) return null
  const version = parseVersion((match[2] as string).trim())
  if (version === null) return null
  return { operator: (match[1] ?? '') as Operator, version }
}

function sameCore(a: ParsedVersion, b: ParsedVersion): boolean {
  return a.major === b.major && a.minor === b.minor && a.patch === b.patch
}

function allows(candidate: ParsedVersion, comparator: Comparator): boolean {
  const order = compareParsed(candidate, comparator.version)
  switch (comparator.operator) {
    case '=':
      return order === 0
    case '>':
      return order > 0
    case '>=':
      return order >= 0
    case '<':
      return order < 0
    case '<=':
      return order <= 0
    case '^': {
      const lower = comparator.version
      if (order < 0) return false
      // Caret allows changes that do not modify the left-most non-zero element.
      if (lower.major > 0) return candidate.major === lower.major
      if (lower.minor > 0) return candidate.major === 0 && candidate.minor === lower.minor
      return candidate.major === 0 && candidate.minor === 0 && candidate.patch === lower.patch
    }
    case '~':
      return order >= 0 && candidate.major === comparator.version.major
        && candidate.minor === comparator.version.minor
    case '':
      return order === 0
    default:
      return false
  }
}

/**
 * Whether `version` satisfies `range`.
 *
 * An unparsable range is unsatisfied rather than permissive: a malformed
 * requirement must not silently admit an incompatible plugin.
 */
export function satisfies(version: string, range: string): boolean {
  const candidate = parseVersion(version)
  if (candidate === null) return false
  const tokens = range.trim().split(/\s+/).filter((token) => token.length > 0)
  if (tokens.length === 0) return false

  const comparators: Comparator[] = []
  for (const token of tokens) {
    const comparator = compileComparator(token)
    if (comparator === null) return false
    comparators.push(comparator)
  }
  if (!comparators.every((comparator) => allows(candidate, comparator))) return false

  if (candidate.prerelease.length === 0) return true
  // A prerelease is only admissible when the range names a prerelease of the
  // same version core (npm's opt-in rule).
  return comparators.some(
    (comparator) => comparator.version.prerelease.length > 0 && sameCore(comparator.version, candidate),
  )
}

/** Whether a range string is syntactically usable, for validation messages. */
export function isValidRange(range: string): boolean {
  const tokens = range.trim().split(/\s+/).filter((token) => token.length > 0)
  if (tokens.length === 0) return false
  return tokens.every((token) => compileComparator(token) !== null)
}
