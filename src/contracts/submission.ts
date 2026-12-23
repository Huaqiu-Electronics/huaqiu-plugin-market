/**
 * Upload and submission/review contracts (v2).
 *
 * A submission references bytes only by `uploadId`; the server reads the upload
 * record (bound to the caller) and re-verifies the archive. Client timestamp,
 * digest, size and URL claims are never accepted for persistence.
 */
import { z } from 'zod'
import {
  artifactSchema,
  installedArtifactInputSchema,
} from './artifact'
import {
  artifactTypeSchema,
  categoryIdSchema,
  compatibilitySchema,
  licenseSchema,
  packageNameSchema,
  pageSchema,
  paginationSchema,
  semverSchema,
} from './common'

export const uploadResponseSchema = z.object({
  id: z.string().min(1),
  fileName: z.string().min(1),
  artifact: artifactSchema,
  createdAt: z.string().datetime(),
})
export type UploadResponse = z.infer<typeof uploadResponseSchema>

export const SUBMISSION_STATUSES = [
  'submitted',
  'under_review',
  'approved',
  'rejected',
  'withdrawn',
] as const
export const submissionStatusSchema = z.enum(SUBMISSION_STATUSES)
export type SubmissionStatus = z.infer<typeof submissionStatusSchema>

/** Optional attribution snapshot; never an installation source. */
export const sourceInfoSchema = z.object({
  kind: z.enum(['registry', 'git', 'local', 'unknown']).default('unknown'),
  reference: z.string().max(500).optional(),
})
export type SourceInfo = z.infer<typeof sourceInfoSchema>

export const createArtifactSubmissionSchema = z.object({
  uploadId: z.string().min(1),
  type: artifactTypeSchema,
  name: packageNameSchema,
  version: semverSchema,
  displayName: z.string().trim().min(1).max(120),
  shortDescription: z.string().trim().min(1).max(2000),
  longDescription: z.string().trim().max(40000).optional(),
  categoryId: categoryIdSchema,
  license: licenseSchema,
  licenseName: z.string().trim().max(120).optional(),
  iconUrl: z.string().url().max(2048).optional(),
  repositoryUrl: z.string().url().max(2048).optional(),
  releaseNotes: z.string().trim().max(8000).optional(),
  /** Client's manifest snapshot claim; compared with the archive's own manifest. */
  manifest: z.record(z.unknown()).optional(),
  compatibility: compatibilitySchema.default({}),
  source: sourceInfoSchema.optional(),
})
export type CreateArtifactSubmissionInput = z.infer<typeof createArtifactSubmissionSchema>

export const createVersionSchema = z.object({
  uploadId: z.string().min(1),
  version: semverSchema,
  releaseNotes: z.string().trim().max(8000).optional(),
  manifest: z.record(z.unknown()).optional(),
  compatibility: compatibilitySchema.default({}),
  source: sourceInfoSchema.optional(),
})
export type CreateVersionInput = z.infer<typeof createVersionSchema>

export const resubmitSchema = z.object({
  uploadId: z.string().min(1),
  releaseNotes: z.string().trim().max(8000).optional(),
})
export type ResubmitInput = z.infer<typeof resubmitSchema>

export const patchArtifactSchema = z.object({
  shortDescription: z.string().trim().min(1).max(2000).optional(),
  longDescription: z.string().trim().max(40000).nullable().optional(),
  categoryId: categoryIdSchema.optional(),
  license: licenseSchema.optional(),
  licenseName: z.string().trim().max(120).nullable().optional(),
  iconUrl: z.string().url().max(2048).nullable().optional(),
  repositoryUrl: z.string().url().max(2048).nullable().optional(),
})
export type PatchArtifactInput = z.infer<typeof patchArtifactSchema>

export const reviewViewSchema = z.object({
  decision: z.enum(['approve', 'reject', 'withdraw', 'request_changes']),
  comment: z.string().nullable(),
  reviewer: z.string().nullable(),
  createdAt: z.string().datetime(),
})
export type ReviewView = z.infer<typeof reviewViewSchema>

export const submissionViewSchema = z.object({
  id: z.string().min(1),
  uploadId: z.string().min(1),
  status: submissionStatusSchema,
  type: artifactTypeSchema,
  name: z.string().min(1),
  version: semverSchema,
  displayName: z.string().min(1),
  shortDescription: z.string(),
  longDescription: z.string().nullable(),
  categoryId: categoryIdSchema,
  license: z.string(),
  licenseName: z.string().nullable(),
  releaseNotes: z.string().nullable(),
  artifact: artifactSchema,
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
  /** Admin-only filter. */
  type: artifactTypeSchema.optional(),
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

/** One artifact owned by the caller (`GET /me/artifacts`). */
export const ownedArtifactSchema = z.object({
  id: z.string().min(1),
  type: artifactTypeSchema,
  name: packageNameSchema,
  displayName: z.string(),
  shortDescription: z.string(),
  longDescription: z.string().nullable(),
  categoryId: categoryIdSchema,
  license: z.string(),
  licenseName: z.string().nullable(),
  repositoryUrl: z.string().nullable(),
  status: z.enum(['active', 'withdrawn']),
  latestVersion: semverSchema.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})
export type OwnedArtifact = z.infer<typeof ownedArtifactSchema>

export const ownedArtifactListSchema = z.object({
  items: z.array(ownedArtifactSchema),
})
export type OwnedArtifactList = z.infer<typeof ownedArtifactListSchema>

export const listArtifactsByOwnerQuerySchema = z.object({
  artifacts: z.array(installedArtifactInputSchema).optional(),
})
