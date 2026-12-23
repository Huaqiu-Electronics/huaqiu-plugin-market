/**
 * Runtime configuration, read from the environment exactly once.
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

/** The POC portal account this build ships with. */
export const DEFAULT_POC_USERNAME = 'admin'
export const DEFAULT_POC_PASSWORD = 'huaqiu'

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:3090'),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().min(1).optional()),

  /** Local object-storage directory for uploaded ZIPs. */
  UPLOAD_DIR: z.string().default('.data/uploads'),
  /** Max upload size (also the archive size cap). */
  UPLOAD_MAX_BYTES: positiveInt(100 * 1024 * 1024),
  /** Archive inspection limits. */
  ARCHIVE_MAX_ENTRIES: positiveInt(2_000, 50_000),
  ARCHIVE_MAX_EXPANDED_BYTES: positiveInt(400 * 1024 * 1024),
  ARCHIVE_MAX_COMPRESSION_RATIO: positiveInt(200, 10_000),
  /** Days an initial pending submission holds its `(type, name)` reservation. */
  RESERVATION_TTL_DAYS: positiveInt(7, 3650),

  HUAQIU_IDENTITY_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  HUAQIU_IDENTITY_TIMEOUT_MS: positiveInt(5_000, 30_000),
  HUAQIU_VALIDATE_URL: z.preprocess(emptyToUndefined, z.string().url().default('https://www.eda.cn/api/token/validate')),
  HUAQIU_VALIDATE_TIMEOUT_MS: positiveInt(5_000, 30_000),
  ALLOW_DEV_IDENTITY: z.enum(['0', '1']).default('0'),
  ADMIN_USER_IDS: z.string().default(''),
  REVIEWER_USER_IDS: z.string().default(''),

  POC_PASSWORD_LOGIN: z.enum(['0', '1']).default('1'),
  POC_ADMIN_USERNAME: z.preprocess(emptyToUndefined, z.string().min(1).default(DEFAULT_POC_USERNAME)),
  POC_ADMIN_PASSWORD: z.preprocess(emptyToUndefined, z.string().min(1).default(DEFAULT_POC_PASSWORD)),
  POC_STORE_FILE: z.string().default('.data/marketplace-store.json'),

  RATE_LIMIT_SUBMISSIONS_PER_MINUTE: positiveInt(10, 1_000),
  RATE_LIMIT_IDENTITY_PER_MINUTE: positiveInt(60, 10_000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
})

export type Config = {
  readonly nodeEnv: 'development' | 'test' | 'production'
  readonly publicBaseUrl: string
  readonly databaseUrl: string | undefined
  readonly uploadDir: string
  readonly uploadMaxBytes: number
  readonly archiveMaxEntries: number
  readonly archiveMaxExpandedBytes: number
  readonly archiveMaxCompressionRatio: number
  readonly reservationTtlDays: number
  readonly huaqiuIdentity: { readonly url: string; readonly timeoutMs: number } | undefined
  readonly huaqiuValidation: { readonly url: string; readonly timeoutMs: number }
  readonly allowDevIdentity: boolean
  readonly passwordLogin: { readonly username: string; readonly password: string } | undefined
  readonly pocStoreFile: string | undefined
  readonly adminUserIds: readonly string[]
  readonly reviewerUserIds: readonly string[]
  readonly rateLimitSubmissionsPerMinute: number
  readonly rateLimitIdentityPerMinute: number
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error'
}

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
  if (value.NODE_ENV === 'production' && !value.HUAQIU_VALIDATE_URL.startsWith('https://')) {
    throw new Error('HUAQIU_VALIDATE_URL must be an https URL in production: it carries the token in its query string')
  }

  const passwordLogin = value.POC_PASSWORD_LOGIN === '1'
    ? { username: value.POC_ADMIN_USERNAME, password: value.POC_ADMIN_PASSWORD }
    : undefined
  const bootstrapAdmins = csv(value.ADMIN_USER_IDS)
  const adminUserIds = passwordLogin === undefined
    ? bootstrapAdmins
    : [...new Set([...bootstrapAdmins, passwordLogin.username.toLowerCase()])]

  const storeFile = value.POC_STORE_FILE.trim()
  const pocStoreFile = storeFile === '' || /^(?:off|none|memory)$/i.test(storeFile) ? undefined : storeFile

  return Object.freeze({
    nodeEnv: value.NODE_ENV,
    publicBaseUrl: value.PUBLIC_BASE_URL.replace(/\/$/, ''),
    databaseUrl: value.DATABASE_URL,
    uploadDir: value.UPLOAD_DIR,
    uploadMaxBytes: value.UPLOAD_MAX_BYTES,
    archiveMaxEntries: value.ARCHIVE_MAX_ENTRIES,
    archiveMaxExpandedBytes: value.ARCHIVE_MAX_EXPANDED_BYTES,
    archiveMaxCompressionRatio: value.ARCHIVE_MAX_COMPRESSION_RATIO,
    reservationTtlDays: value.RESERVATION_TTL_DAYS,
    huaqiuIdentity: value.HUAQIU_IDENTITY_URL === undefined
      ? undefined
      : { url: value.HUAQIU_IDENTITY_URL, timeoutMs: value.HUAQIU_IDENTITY_TIMEOUT_MS },
    huaqiuValidation: { url: value.HUAQIU_VALIDATE_URL, timeoutMs: value.HUAQIU_VALIDATE_TIMEOUT_MS },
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

export function getConfig(): Config {
  cached ??= loadConfig()
  return cached
}

export function setConfigForTesting(config: Config | undefined): void {
  cached = config
}
