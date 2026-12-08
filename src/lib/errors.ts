/**
 * One error type for every refusal, so an HTTP boundary can map failures to a
 * stable body without guessing.
 */
import type { ErrorBody } from '@/contracts'

export type AppErrorCode = ErrorBody['error']['code']

/** A refusal with a wire code; anything else is an internal failure. */
export class AppError extends Error {
  override readonly name = 'AppError'
  readonly code: AppErrorCode
  readonly status: number
  readonly details: Record<string, unknown> | undefined

  constructor(
    code: AppErrorCode,
    message: string,
    options: { status?: number; details?: Record<string, unknown> } = {},
  ) {
    super(message)
    this.code = code
    this.status = options.status ?? DEFAULT_STATUS[code]
    this.details = options.details
  }
}

const DEFAULT_STATUS: Record<AppErrorCode, number> = {
  invalid_input: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unsupported_artifact: 422,
  artifact_mismatch: 422,
  rate_limited: 429,
  internal: 500,
}

export const invalidInput = (message: string, details?: Record<string, unknown>): AppError =>
  new AppError('invalid_input', message, details === undefined ? {} : { details })

export const unauthorized = (message = 'authentication is required'): AppError =>
  new AppError('unauthorized', message)

export const forbidden = (message = 'not permitted'): AppError => new AppError('forbidden', message)

export const notFound = (message = 'not found'): AppError => new AppError('not_found', message)

export const conflict = (message: string, details?: Record<string, unknown>): AppError =>
  new AppError('conflict', message, details === undefined ? {} : { details })

export const unsupportedArtifact = (message: string, details?: Record<string, unknown>): AppError =>
  new AppError('unsupported_artifact', message, details === undefined ? {} : { details })

export const artifactMismatch = (message: string, details?: Record<string, unknown>): AppError =>
  new AppError('artifact_mismatch', message, details === undefined ? {} : { details })

/**
 * Is this one of ours?
 *
 * `instanceof` is checked first and is enough inside one module graph — the
 * automated suite, a single bundle. It is *not* enough under Next's dev server,
 * where the same `AppError` class can be instantiated from two copies of this
 * module: a service thrown `unauthorized()` from one copy failed the check in the
 * other, so a 401 became a 500 "the marketplace failed to handle this request"
 * (and a missing submission became a 500 instead of a 404). The structural check
 * accepts the shape a copy of this class produces, restricted to the codes on the
 * wire, so no other thrown object can claim to be one.
 */
export function isAppError(error: unknown): error is AppError {
  if (error instanceof AppError) return true
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { name?: unknown; code?: unknown; status?: unknown; message?: unknown }
  return (
    candidate.name === 'AppError' &&
    typeof candidate.code === 'string' &&
    candidate.code in DEFAULT_STATUS &&
    typeof candidate.status === 'number' &&
    typeof candidate.message === 'string'
  )
}

/** Convert any thrown value into the wire body, without leaking internals. */
export function toErrorBody(error: unknown): { body: ErrorBody; status: number } {
  if (isAppError(error)) {
    return {
      status: error.status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      },
    }
  }
  return {
    status: 500,
    body: { error: { code: 'internal', message: 'the marketplace failed to handle this request' } },
  }
}
