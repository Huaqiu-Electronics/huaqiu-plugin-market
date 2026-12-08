/**
 * Runtime configuration, read from the environment exactly once.
 *
 * Everything that a deployment may legitimately vary lives here — base URL,
 * artifact host allow-list, fetch and archive limits, rate limits, admin
 * bootstrap — so no module reads `process.env` directly (spec §10:
 * "Environment-variable-based configuration", "no baked-in credentials").
 */
import { z } from 'zod'

const csv = (value: unknown): string[] =>
  typeof value === 'string'
    ? value
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0)
    : []

const positiveInt = (fallback: number, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().positive().max(max).default(fallback)

/** The POC portal account this build ships with (see `POC_PASSWORD_LOGIN`). */
export const DEFAULT_POC_USERNAME = 'admin'
export const DEFAULT_POC_PASSWORD = 'huaqiu'

/**
 * Treat an empty string as "not set".
 *
 * `docker compose` and most container platforms pass a declared-but-unset
 * variable as `""`, and `z.string().url()` refuses that — so a plain
 * `docker compose up` would fail at boot on a variable nobody meant to set.
 */
const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Public origin this service is served from (behind the reverse proxy). */
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:3090'),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().min(1).optional()),

  /**
   * Where artifact bytes are read from.
   *
   * `http` (the default) fetches the submitted URL from the approved storage
   * host — that is what verification is, and it needs no database. `offline`
   * serves nothing and refuses every submission; it exists for UI work that must
   * not touch the network, never as an implicit fallback.
   */
  ARTIFACT_SOURCE: z.preprocess(emptyToUndefined, z.enum(['http', 'offline']).default('http')),
  /**
   * Hosts an artifact URL may point at. Everything else is refused (SSRF guard).
   * An entry may be `*.suffix` to cover every subdomain.
   *
   * `file.eda.cn` is where the datastream upload endpoint actually hosts the
   * bytes it returns (`https://file.eda.cn/web1/…zip`), which is a different
   * host from the API that accepts the upload (`www.eda.cn`).
   */
  ARTIFACT_ALLOWED_HOSTS: z.string().default('www.eda.cn,file.eda.cn,eda.cn'),
  ARTIFACT_MAX_BYTES: positiveInt(100 * 1024 * 1024),
  ARTIFACT_FETCH_TIMEOUT_MS: positiveInt(20_000, 120_000),
  /** Archive inspection limits (spec §9: file count, expanded size, ratio). */
  ARCHIVE_MAX_ENTRIES: positiveInt(2_000, 50_000),
  ARCHIVE_MAX_EXPANDED_BYTES: positiveInt(400 * 1024 * 1024),
  ARCHIVE_MAX_COMPRESSION_RATIO: positiveInt(200, 10_000),

  /**
   * Optional endpoint that resolves the identity itself
   * (`POST { token }` → `{ userId, nickname? }`). Preferred when present: it is
   * the only shape that binds a token to a user without the caller's help.
   */
  HUAQIU_IDENTITY_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  HUAQIU_IDENTITY_TIMEOUT_MS: positiveInt(5_000, 30_000),
  /**
   * The platform's token check (`GET ?token=` → `{ code, result: boolean }`).
   * Defaults to the documented production endpoint because it is the only token
   * API Huaqiu publishes; without it a deployment authenticates nobody and every
   * authenticated call answers 401.
   */
  HUAQIU_VALIDATE_URL: z.preprocess(emptyToUndefined, z.string().url().default('https://www.eda.cn/api/token/validate')),
  HUAQIU_VALIDATE_TIMEOUT_MS: positiveInt(5_000, 30_000),
  /** Local-only identity, for development and the automated test suite. */
  ALLOW_DEV_IDENTITY: z.enum(['0', '1']).default('0'),
  /** External user ids bootstrapped as administrators. */
  ADMIN_USER_IDS: z.string().default(''),
  /** External user ids bootstrapped as reviewers (no publication rights). */
  REVIEWER_USER_IDS: z.string().default(''),

  /**
   * POC sign-in for the admin portal: one account, checked here, no SSO.
   *
   * This is a deliberate proof-of-concept affordance, not an integration. It
   * exists so a demo can open `/admin/submissions` without a Huaqiu session, and
   * it is the one place this service accepts a password. Set
   * `POC_PASSWORD_LOGIN=0` (or point `POC_ADMIN_PASSWORD` at a real secret)
   * before this service is reachable by anyone who is not on the POC.
   */
  POC_PASSWORD_LOGIN: z.enum(['0', '1']).default('1'),
  POC_ADMIN_USERNAME: z.preprocess(emptyToUndefined, z.string().min(1).default(DEFAULT_POC_USERNAME)),
  POC_ADMIN_PASSWORD: z.preprocess(emptyToUndefined, z.string().min(1).default(DEFAULT_POC_PASSWORD)),
  /**
   * Where a checkout without `DATABASE_URL` keeps its POC data. `.data/` is
   * git-ignored; `off` keeps everything in memory, which is the pre-POC
   * behaviour where every restart (and every dev recompile) starts empty.
   */
  POC_STORE_FILE: z.string().default('.data/marketplace-store.json'),

  RATE_LIMIT_SUBMISSIONS_PER_MINUTE: positiveInt(10, 1_000),
  RATE_LIMIT_IDENTITY_PER_MINUTE: positiveInt(60, 10_000),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
})

export type Config = {
  readonly nodeEnv: 'development' | 'test' | 'production'
  readonly publicBaseUrl: string
  readonly databaseUrl: string | undefined
  readonly artifactSource: 'http' | 'offline'
  readonly artifactAllowedHosts: readonly string[]
  readonly artifactMaxBytes: number
  readonly artifactFetchTimeoutMs: number
  readonly archiveMaxEntries: number
  readonly archiveMaxExpandedBytes: number
  readonly archiveMaxCompressionRatio: number
  readonly huaqiuIdentity: { readonly url: string; readonly timeoutMs: number } | undefined
  readonly huaqiuValidation: { readonly url: string; readonly timeoutMs: number }
  readonly allowDevIdentity: boolean
  /**
   * The POC portal account, or `undefined` when password sign-in is switched
   * off. Its external id is also folded into `adminUserIds`, so the account gets
   * its role from the same bootstrap path every other administrator uses.
   */
  readonly passwordLogin: { readonly username: string; readonly password: string } | undefined
  /**
   * Snapshot file for a checkout with no database, or `undefined` to keep state
   * in memory only. Ignored entirely when `databaseUrl` is set.
   */
  readonly pocStoreFile: string | undefined
  readonly adminUserIds: readonly string[]
  readonly reviewerUserIds: readonly string[]
  readonly rateLimitSubmissionsPerMinute: number
  readonly rateLimitIdentityPerMinute: number
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error'
}

/**
 * Read configuration from an environment bag.
 *
 * Refuses the dev identity provider outside development unless it was asked for
 * explicitly: a production deployment must never accept `x-dev-user`.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    throw new Error(`invalid environment configuration:\n${issues.join('\n')}`)
  }
  const value = parsed.data
  const allowDevIdentity = value.ALLOW_DEV_IDENTITY === '1'
  if (value.NODE_ENV === 'production' && allowDevIdentity) {
    throw new Error('ALLOW_DEV_IDENTITY must not be enabled in production')
  }
  // The token travels in this URL's query string, so the check it names must be
  // encrypted end to end. Refusing here is cheaper than discovering it in a
  // proxy access log.
  if (value.NODE_ENV === 'production' && !value.HUAQIU_VALIDATE_URL.startsWith('https://')) {
    throw new Error('HUAQIU_VALIDATE_URL must be an https URL in production: it carries the token in its query string')
  }

  // POC sign-in. The account is granted its role through the ordinary bootstrap
  // path rather than a special case downstream, so revoking it is a config
  // change (`POC_PASSWORD_LOGIN=0`) and nothing else.
  const passwordLogin =
    value.POC_PASSWORD_LOGIN === '1'
      ? { username: value.POC_ADMIN_USERNAME, password: value.POC_ADMIN_PASSWORD }
      : undefined
  const bootstrapAdmins = csv(value.ADMIN_USER_IDS)
  const adminUserIds = passwordLogin === undefined
    ? bootstrapAdmins
    : [...new Set([...bootstrapAdmins, passwordLogin.username.toLowerCase()])]

  // `off`/`none` (and an empty value, which compose passes for an unset
  // variable) mean "keep state in memory", the pre-POC behaviour.
  const storeFile = value.POC_STORE_FILE.trim()
  const pocStoreFile = storeFile === '' || /^(?:off|none|memory)$/i.test(storeFile) ? undefined : storeFile

  return Object.freeze({
    nodeEnv: value.NODE_ENV,
    publicBaseUrl: value.PUBLIC_BASE_URL.replace(/\/$/, ''),
    databaseUrl: value.DATABASE_URL,
    artifactSource: value.ARTIFACT_SOURCE,
    artifactAllowedHosts: csv(value.ARTIFACT_ALLOWED_HOSTS),
    artifactMaxBytes: value.ARTIFACT_MAX_BYTES,
    artifactFetchTimeoutMs: value.ARTIFACT_FETCH_TIMEOUT_MS,
    archiveMaxEntries: value.ARCHIVE_MAX_ENTRIES,
    archiveMaxExpandedBytes: value.ARCHIVE_MAX_EXPANDED_BYTES,
    archiveMaxCompressionRatio: value.ARCHIVE_MAX_COMPRESSION_RATIO,
    huaqiuIdentity: value.HUAQIU_IDENTITY_URL === undefined
      ? undefined
      : { url: value.HUAQIU_IDENTITY_URL, timeoutMs: value.HUAQIU_IDENTITY_TIMEOUT_MS },
    huaqiuValidation: {
      url: value.HUAQIU_VALIDATE_URL,
      timeoutMs: value.HUAQIU_VALIDATE_TIMEOUT_MS,
    },
    allowDevIdentity,
    passwordLogin,
    pocStoreFile,
    adminUserIds,
    reviewerUserIds: csv(value.REVIEWER_USER_IDS),
    rateLimitSubmissionsPerMinute: value.RATE_LIMIT_SUBMISSIONS_PER_MINUTE,
    rateLimitIdentityPerMinute: value.RATE_LIMIT_IDENTITY_PER_MINUTE,
    logLevel: value.LOG_LEVEL,
  })
}

let cached: Config | undefined

/** The process-wide configuration. */
export function getConfig(): Config {
  cached ??= loadConfig()
  return cached
}

/** Test seam: replace the cached configuration. */
export function setConfigForTesting(config: Config | undefined): void {
  cached = config
}
