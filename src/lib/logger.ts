/**
 * Structured logging with a fixed redaction list.
 *
 * Tokens, cookies, authorization headers and digests are never useful in a log
 * line and always useful to an attacker, so they are replaced before the record
 * is serialized (spec §9: "structured logs without logging tokens or sensitive
 * user data").
 */
import { getConfig } from './config'

const REDACTED = '[redacted]'
const SENSITIVE_KEY = /^(?:authorization|cookie|set-cookie|token|access_token|accessToken|x-user-token|password|secret|sha512)$/i

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const
export type Level = keyof typeof LEVELS

export interface Fields {
  readonly [key: string]: unknown
}

function redactValue(key: string, value: unknown): unknown {
  if (SENSITIVE_KEY.test(key)) return REDACTED
  if (typeof value === 'string' && /^bearer\s+/i.test(value)) return REDACTED
  if (Array.isArray(value)) return value.map((entry) => (typeof entry === 'string' && /^bearer\s+/i.test(entry) ? REDACTED : entry))
  return value
}

function emit(level: Level, message: string, fields: Fields = {}): void {
  const threshold = LEVELS[getConfig().logLevel]
  if (LEVELS[level] < threshold) return
  const record: Record<string, unknown> = { level, message, at: new Date().toISOString() }
  for (const [key, value] of Object.entries(fields)) record[key] = redactValue(key, value)
  const line = JSON.stringify(record)
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

export const logger = {
  debug: (message: string, fields?: Fields) => emit('debug', message, fields),
  info: (message: string, fields?: Fields) => emit('info', message, fields),
  warn: (message: string, fields?: Fields) => emit('warn', message, fields),
  error: (message: string, fields?: Fields) => emit('error', message, fields),
}
