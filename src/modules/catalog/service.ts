/**
 * Catalog service: the public read model a DSH client and the public site consume.
 *
 * Visibility is decided here, once (PRD §8.4): only `approved` versions of
 * `active` artifacts are ever described. Pending, rejected and withdrawn versions
 * are omitted; a withdrawn artifact, or an artifact without an approved version,
 * answers `not_found` — identical to an id that never existed.
 */
import type {
  ArtifactDetail,
  ArtifactListQuery,
  ArtifactListResult,
  ArtifactSummary,
  CategoryListResult,
  CheckUpdatesResult,
  InstallationMetadata,
  VersionListResult,
  VersionSummary,
} from '@/contracts'
import { installedArtifactInputSchema } from '@/contracts'
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import { notFound, invalidInput } from '@/lib/errors'
import { compareVersions, maxVersion, satisfies } from '@/lib/semver'
import type { ArtifactRecord, ArtifactSummaryRecord, ArtifactVersionRecord } from '../types'
import type { CategoryService } from '../categories/service'

export interface CatalogService {
  listCategories(): Promise<CategoryListResult>
  listArtifacts(query: ArtifactListQuery): Promise<ArtifactListResult>
  getArtifact(id: string): Promise<ArtifactDetail>
  listArtifactVersions(id: string): Promise<VersionListResult>
  getInstallationMetadata(id: string, version: string): Promise<InstallationMetadata>
}

/** Cap on rows a compatibility-filtered query scans (the requirement lives in a version row). */
const COMPATIBILITY_SCAN_LIMIT = 1_000

export interface CatalogServiceOptions {
  readonly repository: MarketplaceRepository
  readonly categories?: CategoryService
}

export function compatibilityOf(version: ArtifactVersionRecord): VersionSummary['compatibility'] {
  return {
    ...(version.compatibility.dsh === undefined ? {} : { dsh: version.compatibility.dsh }),
    ...(version.compatibility.minManagerVersion === undefined
      ? {}
      : { minManagerVersion: version.compatibility.minManagerVersion }),
  }
}

export function versionSummaryOf(version: ArtifactVersionRecord): VersionSummary {
  return {
    version: version.version,
    releaseNotes: version.releaseNotes,
    publishedAt: (version.publishedAt ?? version.submittedAt).toISOString(),
    size: version.packageSize,
    compatibility: compatibilityOf(version),
  }
}

export function artifactSummaryOf(record: ArtifactSummaryRecord): ArtifactSummary | null {
  const latest = record.latestApprovedVersion
  if (latest === null) return null
  const { artifact } = record
  return {
    id: artifact.id,
    type: artifact.type,
    name: artifact.name,
    displayName: artifact.displayName,
    shortDescription: artifact.shortDescription,
    categoryId: artifact.categoryId,
    license: artifact.license as ArtifactSummary['license'],
    licenseName: artifact.licenseName,
    iconUrl: artifact.iconUrl,
    publisher: { id: artifact.ownerId, name: record.publisherName },
    latestVersion: latest.version,
    compatibility: compatibilityOf(latest),
    updatedAt: artifact.updatedAt.toISOString(),
  }
}

/** Artifact detail for any non-withdrawn artifact, including one with no approved versions yet. */
export function artifactDetailOf(
  artifact: ArtifactRecord,
  approved: readonly ArtifactVersionRecord[],
  publisherName: string,
): ArtifactDetail {
  const latest = approved[0]
  return {
    id: artifact.id,
    type: artifact.type,
    name: artifact.name,
    displayName: artifact.displayName,
    shortDescription: artifact.shortDescription,
    longDescription: artifact.longDescription,
    categoryId: artifact.categoryId as ArtifactDetail['categoryId'],
    license: artifact.license as ArtifactDetail['license'],
    licenseName: artifact.licenseName,
    iconUrl: artifact.iconUrl,
    publisher: { id: artifact.ownerId, name: publisherName },
    latestVersion: (latest?.version ?? artifact.latestPublishedVersion ?? '0.0.0') as ArtifactDetail['latestVersion'],
    compatibility: latest === undefined ? {} : compatibilityOf(latest),
    updatedAt: artifact.updatedAt.toISOString(),
    repositoryUrl: artifact.repositoryUrl,
    createdAt: artifact.createdAt.toISOString(),
    status: 'active',
    versions: approved.map(versionSummaryOf),
  }
}

export function createCatalogService(options: CatalogServiceOptions): CatalogService {
  const { repository } = options

  const visibleArtifact = async (
    id: string,
  ): Promise<{ artifact: ArtifactRecord; approved: readonly ArtifactVersionRecord[]; publisherName: string }> => {
    const artifact = await repository.getArtifactById(id)
    if (artifact === null || artifact.status !== 'active') throw notFound('no such artifact')
    const approved = await repository.listApprovedVersions(artifact.id)
    if (approved.length === 0) throw notFound('no such artifact')
    const publisher = await repository.getUserById(artifact.ownerId)
    return { artifact, approved, publisherName: publisher?.displayName ?? 'unknown' }
  }

  const page = (items: readonly ArtifactSummary[], pageNo: number, pageSize: number, total: number): ArtifactListResult => ({
    items: [...items],
    page: pageNo,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  })

  return {
    async listCategories(): Promise<CategoryListResult> {
      if (options.categories === undefined) {
        return {
          items: (await repository.listCategories())
            .filter((category) => category.enabled)
            .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
            .map((category) => ({
              id: category.id,
              name: category.name,
              description: category.description,
              sortOrder: category.sortOrder,
              enabled: category.enabled,
            })),
        }
      }
      return options.categories.listCategories()
    },

    async listArtifacts(query: ArtifactListQuery): Promise<ArtifactListResult> {
      const base = {
        ...(query.type === 'all' ? {} : { type: query.type }),
        ...(query.category === undefined ? {} : { categoryId: query.category }),
        ...(query.q === undefined || query.q.trim() === '' ? {} : { q: query.q.trim() }),
        status: 'active' as const,
        hasApprovedVersion: true,
        sort: query.sort,
      }

      const needsCompatibilityScan = query.dsh !== undefined || query.manager !== undefined
      if (needsCompatibilityScan) {
        const rows = (await repository.listAllArtifactSummaries(base))
          .filter((record) => accepts(record, query))
          .slice(0, COMPATIBILITY_SCAN_LIMIT)
          .map(artifactSummaryOf)
          .filter((item): item is ArtifactSummary => item !== null)
        const start = (query.page - 1) * query.pageSize
        return page(rows.slice(start, start + query.pageSize), query.page, query.pageSize, rows.length)
      }

      const result = await repository.listArtifacts({
        ...base,
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      })
      const items = result.items.map(artifactSummaryOf).filter((item): item is ArtifactSummary => item !== null)
      return page(items, query.page, query.pageSize, result.total)
    },

    async getArtifact(id: string): Promise<ArtifactDetail> {
      const { artifact, approved, publisherName } = await visibleArtifact(id)
      return artifactDetailOf(artifact, approved, publisherName)
    },

    async listArtifactVersions(id: string): Promise<VersionListResult> {
      const { artifact, approved } = await visibleArtifact(id)
      return {
        id: artifact.id,
        type: artifact.type,
        name: artifact.name,
        items: approved.map(versionSummaryOf),
      }
    },

    async getInstallationMetadata(id: string, version: string): Promise<InstallationMetadata> {
      const { artifact } = await visibleArtifact(id)
      const row = await repository.getVersion(artifact.id, version)
      // A pending, rejected or withdrawn version is indistinguishable from a missing one.
      if (row === null || row.status !== 'approved') throw notFound('no such approved version')
      return {
        id: artifact.id,
        type: artifact.type,
        name: artifact.name,
        displayName: artifact.displayName,
        version: row.version,
        description: artifact.shortDescription,
        artifact: { url: row.artifactUrl, sha512: row.sha512, size: row.packageSize },
        compatibility: compatibilityOf(row),
        manifest: row.manifest,
        market: { schemaVersion: 1, type: artifact.type, name: artifact.name, version: row.version },
        publishedAt: (row.publishedAt ?? row.submittedAt).toISOString(),
      }
    },
  }
}

/**
 * Whether the latest approved version satisfies the optional compatibility
 * filters. A requirement the artifact does not declare is not a rejection: an
 * absent requirement is not an incompatible one, and the client installer reads
 * it the same way.
 */
function accepts(record: ArtifactSummaryRecord, query: ArtifactListQuery): boolean {
  const latest = record.latestApprovedVersion
  if (latest === null) return false
  const { dsh, minManagerVersion: manager } = latest.compatibility
  if (query.dsh !== undefined && dsh !== undefined && !satisfies(query.dsh, dsh)) return false
  if (query.manager !== undefined && manager !== undefined) {
    const order = compareVersions(query.manager, manager)
    if (order === null || order < 0) return false
  }
  return true
}

/** Update checking (PRD §8.8): newer approved active versions, no fetch, no hashing. */
export function createUpdateService(repository: MarketplaceRepository): {
  checkArtifactUpdates(input: { artifacts: readonly { type: 'plugin' | 'skill'; name: string; version: string }[] }): Promise<CheckUpdatesResult>
} {
  return {
    async checkArtifactUpdates(input): Promise<CheckUpdatesResult> {
      if (input.artifacts.length > 500) {
        throw invalidInput('at most 500 artifacts may be checked in one request')
      }
      const updates: CheckUpdatesResult['updates'] = []
      const seen = new Set<string>()
      for (const raw of input.artifacts) {
        const parsed = installedArtifactInputSchema.safeParse(raw)
        if (!parsed.success) throw invalidInput('an installed artifact entry is invalid')
        const item = parsed.data
        const key = `${item.type}\u0000${item.name}`
        if (seen.has(key)) continue
        seen.add(key)

        const artifact = await repository.getArtifactByTypeName(item.type, item.name)
        if (artifact === null || artifact.status !== 'active') continue
        const approved = await repository.listApprovedVersions(artifact.id)
        const latest = maxVersion(approved)
        if (latest === undefined) continue
        const order = compareVersions(latest.version, item.version)
        if (order === null || order <= 0) continue
        updates.push({
          id: artifact.id,
          type: artifact.type,
          name: artifact.name,
          installedVersion: item.version,
          latestVersion: latest.version,
          releaseNotes: latest.releaseNotes,
          publishedAt: (latest.publishedAt ?? latest.submittedAt).toISOString(),
          artifact: { url: latest.artifactUrl, sha512: latest.sha512, size: latest.packageSize },
          compatibility: compatibilityOf(latest),
        })
      }
      return { updates }
    },
  }
}
