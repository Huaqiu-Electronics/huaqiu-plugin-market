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

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Public origin this service is served from (behind the reverse proxy). */
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:3090'),
  DATABASE_URL: z.string().min(1).optional(),

  /** Hosts an artifact URL may point at. Everything else is refused (SSRF guard). */
  ARTIFACT_ALLOWED_HOSTS: z.string().default('www.eda.cn,eda.cn'),
  ARTIFACT_MAX_BYTES: positiveInt(100 * 1024 * 1024),
  ARTIFACT_FETCH_TIMEOUT_MS: positiveInt(20_000, 120_000),
  /** Archive inspection limits (spec §9: file count, expanded size, ratio). */
  ARCHIVE_MAX_ENTRIES: positiveInt(2_000, 50_000),
  ARCHIVE_MAX_EXPANDED_BYTES: positiveInt(400 * 1024 * 1024),
  ARCHIVE_MAX_COMPRESSION_RATIO: positiveInt(200, 10_000),

  /** Huaqiu identity verification endpoint (POST { token } → { userId, … }). */
  HUAQIU_IDENTITY_URL: z.string().url().optional(),
  HUAQIU_IDENTITY_TIMEOUT_MS: positiveInt(5_000, 30_000),
  /** Local-only identity, for development and the automated test suite. */
  ALLOW_DEV_IDENTITY: z.enum(['0', '1']).default('0'),
  /** External user ids bootstrapped as administrators. */
  ADMIN_USER_IDS: z.string().default(''),
  /** External user ids bootstrapped as reviewers (no publication rights). */
  REVIEWER_USER_IDS: z.string().default(''),

  RATE_LIMIT_SUBMISSIONS_PER_MINUTE: positiveInt(10, 1_000),
  RATE_LIMIT_IDENTITY_PER_MINUTE: positiveInt(60, 10_000),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
})

export type Config = {
  readonly nodeEnv: 'development' | 'test' | 'production'
  readonly publicBaseUrl: string
  readonly databaseUrl: string | undefined
  readonly artifactAllowedHosts: readonly string[]
  readonly artifactMaxBytes: number
  readonly artifactFetchTimeoutMs: number
  readonly archiveMaxEntries: number
  readonly archiveMaxExpandedBytes: number
  readonly archiveMaxCompressionRatio: number
  readonly huaqiuIdentity: { readonly url: string; readonly timeoutMs: number } | undefined
  readonly allowDevIdentity: boolean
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
  if (value.NODE_ENV === 'production' && value.HUAQIU_IDENTITY_URL === undefined) {
    throw new Error('HUAQIU_IDENTITY_URL is required in production: the marketplace does not run its own login')
  }
  return Object.freeze({
    nodeEnv: value.NODE_ENV,
    publicBaseUrl: value.PUBLIC_BASE_URL.replace(/\/$/, ''),
    databaseUrl: value.DATABASE_URL,
    artifactAllowedHosts: csv(value.ARTIFACT_ALLOWED_HOSTS),
    artifactMaxBytes: value.ARTIFACT_MAX_BYTES,
    artifactFetchTimeoutMs: value.ARTIFACT_FETCH_TIMEOUT_MS,
    archiveMaxEntries: value.ARCHIVE_MAX_ENTRIES,
    archiveMaxExpandedBytes: value.ARCHIVE_MAX_EXPANDED_BYTES,
    archiveMaxCompressionRatio: value.ARCHIVE_MAX_COMPRESSION_RATIO,
    huaqiuIdentity: value.HUAQIU_IDENTITY_URL === undefined
      ? undefined
      : { url: value.HUAQIU_IDENTITY_URL, timeoutMs: value.HUAQIU_IDENTITY_TIMEOUT_MS },
    allowDevIdentity,
    adminUserIds: csv(value.ADMIN_USER_IDS),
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
