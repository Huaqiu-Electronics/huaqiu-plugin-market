/**
 * HTTP boundary helpers: JSON responses, schema-validated bodies and query
 * strings, and one place that turns a thrown value into a response.
 */
import type { ZodType, ZodTypeDef } from 'zod'
import { logger } from './logger'
import { AppError, invalidInput, toErrorBody } from './errors'

export const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
} as const

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

export function errorResponse(error: unknown): Response {
  const { body, status } = toErrorBody(error)
  if (status >= 500) logger.error('request failed', { error: describe(error) })
  return json(body, status)
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/**
 * Run a handler and convert every failure into the shared error body.
 *
 * `AppError` keeps its code and status; anything else becomes a 500 and is
 * logged with its stack, never returned to the caller.
 */
export async function handle(fn: () => Promise<Response> | Response): Promise<Response> {
  try {
    return await fn()
  } catch (error) {
    return errorResponse(error)
  }
}

/** Parse a JSON body against a schema, refusing unknown fields. */
export async function readJson<T>(request: Request, schema: ZodType<T, ZodTypeDef, unknown>): Promise<T> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    throw invalidInput('the request body must be JSON')
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw invalidInput('the request body is invalid', formatIssues(parsed.error.issues))
  return parsed.data
}

/** Parse a query string against a schema. */
export function readQuery<T>(request: Request, schema: ZodType<T, ZodTypeDef, unknown>): T {
  const { searchParams } = new URL(request.url)
  const bag: Record<string, string | string[]> = {}
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key)
    bag[key] = values.length > 1 ? values : (values[0] as string)
  }
  const parsed = schema.safeParse(bag)
  if (!parsed.success) throw invalidInput('the query is invalid', formatIssues(parsed.error.issues))
  return parsed.data
}

function formatIssues(issues: { path: (string | number)[]; message: string }[]): Record<string, unknown> {
  return {
    issues: issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  }
}

/** Rethrow an `AppError` unchanged; used where a helper swallowed the type. */
export function rethrow(error: unknown): never {
  if (error instanceof AppError) throw error
  throw error
}
