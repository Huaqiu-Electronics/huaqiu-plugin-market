/**
 * Shared primitives for every marketplace contract.
 *
 * These schemas are the single source of truth for input validation AND for the
 * OpenAPI document under `docs/api/openapi.yaml`; the DSH plugin validates the
 * same shapes on its side of the wire.
 */
import { z } from 'zod'

/**
 * An npm-style package name, character for character what DSH's install-spec
 * parser accepts: lowercase URL-safe segments, an optional scope, no leading
 * dot or underscore.
 */
export const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

export const packageNameSchema = z
  .string()
  .min(1)
  .max(214)
  .regex(PACKAGE_NAME_PATTERN, 'must be a valid package name')

/**
 * SemVer 2.0.0, build metadata included. Marketplace versions are exact — a
 * range is never a publishable version.
 */
export const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export const semverSchema = z
  .string()
  .max(128)
  .regex(SEMVER_PATTERN, 'must be an exact SemVer version')

/** SHA-512 as lowercase hex — the digest the installer recomputes over bytes. */
export const SHA512_PATTERN = /^[a-f0-9]{128}$/

export const sha512Schema = z
  .string()
  .regex(SHA512_PATTERN, 'must be a 128-character lowercase hex SHA-512 digest')

/** Pagination input shared by the catalog and the admin queues. */
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})
export type Pagination = z.infer<typeof paginationSchema>

/** One page of results plus the totals a client needs to walk them. */
export const pageSchema = paginationSchema.extend({
  total: z.number().int().min(0),
  totalPages: z.number().int().min(0),
})

/** Category is a small controlled vocabulary so filtering stays meaningful. */
export const CATEGORIES = ['pcb', 'schematic', 'library', 'manufacturing', 'workflow', 'other'] as const
export const categorySchema = z.enum(CATEGORIES)
export type Category = z.infer<typeof categorySchema>

/** DSH runtime requirement, e.g. `^0.2.2-rc.1`. */
export const compatibilitySchema = z.object({
  dsh: z.string().min(1).max(128).optional(),
  minManagerVersion: semverSchema.optional(),
})
export type Compatibility = z.infer<typeof compatibilitySchema>

/** Error body used by every endpoint, including unhandled failures. */
export const errorBodySchema = z.object({
  error: z.object({
    code: z.enum([
      'invalid_input',
      'unauthorized',
      'forbidden',
      'not_found',
      'conflict',
      'unsupported_artifact',
      'artifact_mismatch',
      'rate_limited',
      'internal',
    ]),
    message: z.string(),
    details: z.record(z.unknown()).optional(),
  }),
})
export type ErrorBody = z.infer<typeof errorBodySchema>

/** Shape of an absolute artifact URL, before the host allow-list is applied. */
export const absoluteHttpsUrlSchema = z
  .string()
  .max(2048)
  .url()
  .refine((value) => value.startsWith('https://'), 'must be an https URL')
