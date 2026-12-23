/**
 * Shared primitives for every marketplace contract (v2).
 *
 * These schemas are the single source of truth for input validation AND for the
 * OpenAPI document under `docs/api/openapi.yaml`; the DSH plugin validates the
 * same shapes on its side of the wire.
 */
import { z } from 'zod'

/** npm-style package name (DSH's install-spec grammar). Also accepts kebab skill names. */
export const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

export const packageNameSchema = z
  .string()
  .min(1)
  .max(214)
  .regex(PACKAGE_NAME_PATTERN, 'must be a valid package name')

/** Skill names are single-segment kebab-case. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const skillNameSchema = z.string().min(1).max(64).regex(SKILL_NAME_PATTERN, 'must be a kebab-case skill name')

export const artifactTypeSchema = z.enum(['plugin', 'skill'])
export type ArtifactType = z.infer<typeof artifactTypeSchema>

/** SemVer 2.0.0 exact version; ranges are never accepted as versions. */
export const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export const semverSchema = z
  .string()
  .max(128)
  .regex(SEMVER_PATTERN, 'must be an exact SemVer version')

/** SHA-512 as lowercase hex. */
export const SHA512_PATTERN = /^[a-f0-9]{128}$/
export const sha512Schema = z
  .string()
  .regex(SHA512_PATTERN, 'must be a 128-character lowercase hex SHA-512 digest')

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})
export type Pagination = z.infer<typeof paginationSchema>

export const pageSchema = paginationSchema.extend({
  total: z.number().int().min(0),
  totalPages: z.number().int().min(0),
})

/** Category ids are slugs served by `GET /api/v1/categories`. */
export const categoryIdSchema = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/)

/** Predefined license ids (PRD §6.2). */
export const LICENSE_IDS = [
  'MIT',
  'Apache-2.0',
  'GPL-3.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'LGPL-3.0',
  'MPL-2.0',
  'Proprietary',
  'Other',
] as const
export const licenseSchema = z.enum(LICENSE_IDS)
export type LicenseId = z.infer<typeof licenseSchema>

/** DSH runtime requirement, e.g. `^0.2.2-rc.1`. */
export const compatibilitySchema = z.object({
  dsh: z.string().min(1).max(128).optional(),
  minManagerVersion: semverSchema.optional(),
})
export type Compatibility = z.infer<typeof compatibilitySchema>

export const ERROR_CODES = [
  'invalid_input',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'unsupported_artifact',
  'artifact_mismatch',
  'rate_limited',
  'internal',
] as const
export const errorCodeSchema = z.enum(ERROR_CODES)
export type ErrorCode = z.infer<typeof errorCodeSchema>

/** Error body used by every endpoint, including unhandled failures. */
export const errorBodySchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    details: z.record(z.unknown()).optional(),
  }),
})
export type ErrorBody = z.infer<typeof errorBodySchema>

/** Stable conflict reasons carried in `error.details.reason`. */
export const CONFLICT_REASONS = [
  'artifact_name_reserved',
  'version_pending',
  'version_published',
  'version_not_greater',
  'submission_not_rejected',
  'artifact_withdrawn',
] as const

/** ISO-8601 UTC timestamp string emitted by every v2 endpoint. */
export const isoDatetimeSchema = z.string().datetime()
