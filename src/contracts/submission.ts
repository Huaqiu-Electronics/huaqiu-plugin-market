/**
 * Submission and review contracts.
 *
 * The client-reported digest is an assertion the server verifies, never proof
 * (spec §5). `manifest` is the plugin's own `package.json` snapshot; the server
 * re-reads it from the artifact and rejects a mismatch.
 */
import { z } from 'zod'
import {
  absoluteHttpsUrlSchema,
  categorySchema,
  compatibilitySchema,
  packageNameSchema,
  pageSchema,
  paginationSchema,
  semverSchema,
  sha512Schema,
} from './common'

export const SUBMISSION_STATUSES = [
  'submitted',
  'under_review',
  'approved',
  'rejected',
  'withdrawn',
] as const
export const submissionStatusSchema = z.enum(SUBMISSION_STATUSES)
export type SubmissionStatus = z.infer<typeof submissionStatusSchema>

/** Optional attribution/source reference; never an installation source. */
export const sourceInfoSchema = z.object({
  kind: z.enum(['registry', 'git', 'local', 'unknown']).default('unknown'),
  reference: z.string().max(500).optional(),
})
export type SourceInfo = z.infer<typeof sourceInfoSchema>

export const manifestSchema = z
  .object({
    name: packageNameSchema,
    version: semverSchema,
    dsh: z
      .object({
        bundle: z.object({ patch: z.string().min(1) }).passthrough().optional(),
      })
      .passthrough()
      .optional(),
    engines: z.record(z.string()).optional(),
    peerDependencies: z.record(z.string()).optional(),
  })
  .passthrough()

export const createSubmissionSchema = z.object({
  name: packageNameSchema,
  version: semverSchema,
  displayName: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(''),
  category: categorySchema,
  iconUrl: z.string().url().max(2048).optional(),
  repositoryUrl: z.string().url().max(2048).optional(),
  releaseNotes: z.string().trim().max(8000).optional(),
  manifest: manifestSchema,
  artifactUrl: absoluteHttpsUrlSchema,
  sha512: sha512Schema,
  artifactSize: z.number().int().positive().max(512 * 1024 * 1024),
  compatibility: compatibilitySchema.default({}),
  source: sourceInfoSchema.optional(),
})
export type CreateSubmissionInput = z.infer<typeof createSubmissionSchema>

export const resubmitSchema = z.object({
  artifactUrl: absoluteHttpsUrlSchema,
  sha512: sha512Schema,
  artifactSize: z.number().int().positive().max(512 * 1024 * 1024),
  releaseNotes: z.string().trim().max(8000).optional(),
})
export type ResubmitInput = z.infer<typeof resubmitSchema>

/** A review decision as the submitter and the admin queue see it. */
export const reviewViewSchema = z.object({
  decision: z.enum(['approve', 'reject', 'withdraw', 'request_changes']),
  comment: z.string().nullable(),
  reviewer: z.string().nullable(),
  createdAt: z.string().datetime(),
})
export type ReviewView = z.infer<typeof reviewViewSchema>

export const submissionViewSchema = z.object({
  id: z.string().min(1),
  status: submissionStatusSchema,
  pluginName: packageNameSchema.nullable(),
  version: semverSchema,
  submitter: z.string(),
  artifact: z.object({
    url: z.string().url(),
    sha512: sha512Schema,
    size: z.number().int().positive(),
  }),
  releaseNotes: z.string().nullable(),
  submittedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  publishedAt: z.string().datetime().nullable(),
  rejectionReason: z.string().nullable(),
  reviews: z.array(reviewViewSchema),
})
export type SubmissionView = z.infer<typeof submissionViewSchema>

export const submissionListQuerySchema = paginationSchema.extend({
  status: submissionStatusSchema.optional(),
  q: z.string().trim().max(200).optional(),
})
export type SubmissionListQuery = z.infer<typeof submissionListQuerySchema>

export const submissionListResultSchema = pageSchema.extend({
  items: z.array(submissionViewSchema),
})
export type SubmissionListResult = z.infer<typeof submissionListResultSchema>

export const approveSchema = z.object({
  comment: z.string().trim().max(4000).optional(),
})

export const rejectSchema = z.object({
  reason: z.string().trim().min(3).max(4000),
})

export const withdrawSchema = z.object({
  reason: z.string().trim().max(4000).optional(),
})
