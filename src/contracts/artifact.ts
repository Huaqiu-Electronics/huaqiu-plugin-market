/**
 * Catalog contracts (v2): what a browsing client sees.
 *
 * Only approved versions of active artifacts are represented here; the service
 * layer enforces that. Shapes follow PRD §8.4 verbatim.
 */
import { z } from 'zod'
import {
  artifactTypeSchema,
  categoryIdSchema,
  compatibilitySchema,
  licenseSchema,
  packageNameSchema,
  pageSchema,
  paginationSchema,
  semverSchema,
  sha512Schema,
} from './common'

export const publisherSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
})
export type Publisher = z.infer<typeof publisherSchema>

export const artifactSummarySchema = z.object({
  id: z.string().min(1),
  type: artifactTypeSchema,
  name: packageNameSchema,
  displayName: z.string().min(1),
  shortDescription: z.string(),
  categoryId: categoryIdSchema,
  license: licenseSchema,
  licenseName: z.string().nullable().optional(),
  iconUrl: z.string().nullable(),
  publisher: publisherSchema,
  latestVersion: semverSchema,
  compatibility: compatibilitySchema,
  updatedAt: z.string().datetime(),
})
export type ArtifactSummary = z.infer<typeof artifactSummarySchema>

export const versionSummarySchema = z.object({
  version: semverSchema,
  releaseNotes: z.string().nullable(),
  publishedAt: z.string().datetime(),
  size: z.number().int().positive(),
  compatibility: compatibilitySchema,
})
export type VersionSummary = z.infer<typeof versionSummarySchema>

export const artifactDetailSchema = artifactSummarySchema.extend({
  longDescription: z.string().nullable(),
  repositoryUrl: z.string().nullable(),
  createdAt: z.string().datetime(),
  status: z.literal('active'),
  versions: z.array(versionSummarySchema),
})
export type ArtifactDetail = z.infer<typeof artifactDetailSchema>

export const artifactSchema = z.object({
  url: z.string().url(),
  sha512: sha512Schema,
  size: z.number().int().positive(),
})
export type Artifact = z.infer<typeof artifactSchema>

export const installationMetadataSchema = z.object({
  id: z.string().min(1),
  type: artifactTypeSchema,
  name: z.string().min(1),
  displayName: z.string().min(1),
  version: semverSchema,
  description: z.string().nullable(),
  artifact: artifactSchema,
  compatibility: compatibilitySchema,
  manifest: z.record(z.unknown()),
  market: z.record(z.unknown()),
  publishedAt: z.string().datetime(),
})
export type InstallationMetadata = z.infer<typeof installationMetadataSchema>

export const artifactListQuerySchema = paginationSchema.extend({
  type: z.enum(['all', 'plugin', 'skill']).default('all'),
  category: categoryIdSchema.optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(['name', 'updated', 'created']).default('updated'),
  dsh: semverSchema.optional(),
  manager: semverSchema.optional(),
})
export type ArtifactListQuery = z.infer<typeof artifactListQuerySchema>

export const artifactListResultSchema = pageSchema.extend({
  items: z.array(artifactSummarySchema),
})
export type ArtifactListResult = z.infer<typeof artifactListResultSchema>

export const versionListResultSchema = z.object({
  id: z.string().min(1),
  type: artifactTypeSchema,
  name: z.string().min(1),
  items: z.array(versionSummarySchema),
})
export type VersionListResult = z.infer<typeof versionListResultSchema>

export const installedArtifactInputSchema = z.object({
  type: artifactTypeSchema,
  name: packageNameSchema,
  version: semverSchema,
})
export type InstalledArtifactInput = z.infer<typeof installedArtifactInputSchema>

export const checkUpdatesSchema = z.object({
  artifacts: z.array(installedArtifactInputSchema).max(500),
})
export type CheckUpdatesInput = z.infer<typeof checkUpdatesSchema>

export const availableUpdateSchema = z.object({
  id: z.string().min(1),
  type: artifactTypeSchema,
  name: packageNameSchema,
  installedVersion: semverSchema,
  latestVersion: semverSchema,
  releaseNotes: z.string().nullable(),
  publishedAt: z.string().datetime(),
  artifact: artifactSchema,
  compatibility: compatibilitySchema,
})
export type AvailableUpdate = z.infer<typeof availableUpdateSchema>

export const checkUpdatesResultSchema = z.object({
  updates: z.array(availableUpdateSchema),
})
export type CheckUpdatesResult = z.infer<typeof checkUpdatesResultSchema>
