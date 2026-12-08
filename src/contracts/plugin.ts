/**
 * Catalog contracts: what a browsing client sees.
 *
 * Only approved versions of active, public plugins may be represented here
 * (spec §6). The service layer enforces that; these schemas describe the shapes
 * after the rule has been applied.
 */
import { z } from 'zod'
import {
  categorySchema,
  compatibilitySchema,
  packageNameSchema,
  pageSchema,
  paginationSchema,
  semverSchema,
  sha512Schema,
} from './common'

/** Publisher attribution attached to a catalog entry. */
export const publisherSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
})
export type Publisher = z.infer<typeof publisherSchema>

/** One card in the catalog listing. */
export const pluginSummarySchema = z.object({
  name: packageNameSchema,
  displayName: z.string().min(1),
  description: z.string(),
  category: categorySchema,
  iconUrl: z.string().url().nullable(),
  publisher: publisherSchema,
  latestVersion: semverSchema.optional(),
  compatibility: compatibilitySchema.optional(),
  updatedAt: z.string().datetime(),
})
export type PluginSummary = z.infer<typeof pluginSummarySchema>

/** A version row inside a detail response. */
export const versionSummarySchema = z.object({
  version: semverSchema,
  description: z.string().nullable(),
  compatibility: compatibilitySchema,
  publishedAt: z.string().datetime(),
})
export type VersionSummary = z.infer<typeof versionSummarySchema>

/** Plugin detail: metadata plus the approved version list. */
export const pluginDetailSchema = pluginSummarySchema.extend({
  repositoryUrl: z.string().url().nullable(),
  createdAt: z.string().datetime(),
  versions: z.array(versionSummarySchema),
})
export type PluginDetail = z.infer<typeof pluginDetailSchema>

/** The immutable artifact facts an installer needs. */
export const artifactSchema = z.object({
  url: z.string().url(),
  sha512: sha512Schema,
  size: z.number().int().positive(),
})
export type Artifact = z.infer<typeof artifactSchema>

/**
 * Installation metadata for one approved version. This is the only response a
 * DSH client may install from (spec §6): a catalog listing is not installation
 * authorization.
 */
export const installationMetadataSchema = z.object({
  name: packageNameSchema,
  displayName: z.string().min(1),
  version: semverSchema,
  description: z.string().nullable(),
  artifact: artifactSchema,
  compatibility: compatibilitySchema,
  manifest: z.record(z.unknown()),
  publishedAt: z.string().datetime(),
})
export type InstallationMetadata = z.infer<typeof installationMetadataSchema>

export const pluginListQuerySchema = paginationSchema.extend({
  q: z.string().trim().max(200).optional(),
  category: categorySchema.optional(),
  sort: z.enum(['name', 'updated', 'created']).default('updated'),
  /** Filter to plugins whose latest approved version accepts this DSH version. */
  dsh: semverSchema.optional(),
  /** Filter to plugins whose latest approved version declares a compatible manager. */
  manager: semverSchema.optional(),
})
export type PluginListQuery = z.infer<typeof pluginListQuerySchema>

export const pluginListResultSchema = pageSchema.extend({
  items: z.array(pluginSummarySchema),
})
export type PluginListResult = z.infer<typeof pluginListResultSchema>

export const versionListResultSchema = z.object({
  name: packageNameSchema,
  items: z.array(versionSummarySchema),
})
export type VersionListResult = z.infer<typeof versionListResultSchema>
