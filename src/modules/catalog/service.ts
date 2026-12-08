/**
 * Catalog service: the read model a DSH client and the public site consume.
 *
 * Visibility is decided here, once (spec §6): only versions with status
 * APPROVED are ever described, and only plugins that are ACTIVE and PUBLIC are
 * ever listed. A withdrawn plugin disappears from the catalog without any of its
 * rows being deleted, which is what makes withdrawal reversible.
 */
import type { MarketplaceRepository, PluginSummaryRecord } from '@/infrastructure/database/repository'
import type {
  InstallationMetadata,
  PluginDetail,
  PluginListQuery,
  PluginListResult,
  PluginSummary,
  VersionListResult,
  VersionSummary,
} from '@/contracts'
import { notFound } from '@/lib/errors'
import { compareVersions, satisfies } from '@/lib/semver'
import type { PluginRecord, VersionRecord } from '../types'

export interface CatalogService {
  listPlugins(query: PluginListQuery): Promise<PluginListResult>
  getPlugin(name: string): Promise<PluginDetail>
  listVersions(name: string): Promise<VersionListResult>
  getInstallationMetadata(name: string, version: string): Promise<InstallationMetadata>
}

/**
 * Cap on the rows a compatibility-filtered query scans.
 *
 * `dsh`/`manager` filters are applied after the database read, because the
 * requirement lives inside a version's manifest. A bounded scan keeps that honest
 * and cheap; a marketplace large enough to exceed it pages in the admin tool
 * instead of scanning the whole table per request.
 */
const COMPATIBILITY_SCAN_LIMIT = 1_000

export function createCatalogService(repository: MarketplaceRepository): CatalogService {
  const summaryOf = (record: PluginSummaryRecord): PluginSummary => {
    const latest = record.latestApprovedVersion
    return {
      name: record.plugin.name,
      displayName: record.plugin.displayName,
      description: record.plugin.description,
      category: record.plugin.category as PluginSummary['category'],
      iconUrl: record.plugin.iconUrl,
      publisher: { id: record.plugin.authorId, name: record.publisherName },
      ...(latest === null ? {} : { latestVersion: latest.version }),
      ...(latest === null ? {} : { compatibility: compatibilityOf(latest) }),
      updatedAt: record.plugin.updatedAt.toISOString(),
    }
  }

  const versionSummaryOf = (version: VersionRecord): VersionSummary => ({
    version: version.version,
    description: version.description,
    compatibility: compatibilityOf(version),
    publishedAt: (version.publishedAt ?? version.createdAt).toISOString(),
  })

  const visiblePlugin = async (name: string): Promise<{ plugin: PluginRecord; approved: readonly VersionRecord[] }> => {
    const plugin = await repository.getPluginByName(name)
    if (plugin === null || plugin.status !== 'ACTIVE' || plugin.visibility !== 'PUBLIC') {
      throw notFound('no such plugin')
    }
    const approved = await repository.listApprovedVersions(plugin.id)
    // A plugin whose every version is pending, rejected or withdrawn is not part
    // of the catalog: there is nothing to install and nothing to describe.
    if (approved.length === 0) throw notFound('no such plugin')
    return { plugin, approved }
  }

  return {
    async listPlugins(query: PluginListQuery): Promise<PluginListResult> {
      const base = {
        ...(query.q === undefined ? {} : { q: query.q }),
        ...(query.category === undefined ? {} : { category: query.category }),
        status: 'ACTIVE' as const,
        visibility: 'PUBLIC' as const,
        hasApprovedVersion: true,
        sort: query.sort,
      }

      const needsCompatibilityScan = query.dsh !== undefined || query.manager !== undefined
      const rows = needsCompatibilityScan
        ? (await repository.listAllPluginSummaries(base))
          .filter((record) => accepts(record, query))
          .slice(0, COMPATIBILITY_SCAN_LIMIT)
        : undefined

      if (rows !== undefined) {
        const start = (query.page - 1) * query.pageSize
        return {
          items: rows.slice(start, start + query.pageSize).map(summaryOf),
          page: query.page,
          pageSize: query.pageSize,
          total: rows.length,
          totalPages: Math.max(1, Math.ceil(rows.length / query.pageSize)),
        }
      }

      const page = await repository.listPlugins({
        ...base,
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      })
      return {
        items: page.items.map(summaryOf),
        page: query.page,
        pageSize: query.pageSize,
        total: page.total,
        totalPages: Math.max(1, Math.ceil(page.total / query.pageSize)),
      }
    },

    async getPlugin(name: string): Promise<PluginDetail> {
      const { plugin, approved } = await visiblePlugin(name)
      const publisher = await repository.getUserById(plugin.authorId)
      const latest = approved[0]
      return {
        name: plugin.name,
        displayName: plugin.displayName,
        description: plugin.description,
        category: plugin.category as PluginDetail['category'],
        iconUrl: plugin.iconUrl,
        publisher: { id: plugin.authorId, name: publisher?.displayName ?? 'unknown' },
        ...(latest === undefined ? {} : { latestVersion: latest.version }),
        ...(latest === undefined ? {} : { compatibility: compatibilityOf(latest) }),
        repositoryUrl: plugin.repositoryUrl,
        createdAt: plugin.createdAt.toISOString(),
        updatedAt: plugin.updatedAt.toISOString(),
        versions: approved.map(versionSummaryOf),
      }
    },

    async listVersions(name: string): Promise<VersionListResult> {
      const { plugin, approved } = await visiblePlugin(name)
      return { name: plugin.name, items: approved.map(versionSummaryOf) }
    },

    async getInstallationMetadata(name: string, version: string): Promise<InstallationMetadata> {
      const { plugin } = await visiblePlugin(name)
      const row = await repository.getVersion(plugin.id, version)
      // A pending or withdrawn version is indistinguishable from a missing one:
      // the public API never reports unpublished state.
      if (row === null || row.status !== 'APPROVED' || row.pluginId !== plugin.id) {
        throw notFound('no such approved version')
      }
      return {
        name: plugin.name,
        displayName: plugin.displayName,
        version: row.version,
        description: row.description,
        artifact: { url: row.artifactUrl, sha512: row.sha512, size: row.artifactSize },
        compatibility: compatibilityOf(row),
        manifest: row.manifest,
        publishedAt: (row.publishedAt ?? row.createdAt).toISOString(),
      }
    },
  }
}

function compatibilityOf(version: VersionRecord): VersionSummary['compatibility'] {
  return {
    ...(version.compatibility.dsh === undefined ? {} : { dsh: version.compatibility.dsh }),
    ...(version.compatibility.minManagerVersion === undefined
      ? {}
      : { minManagerVersion: version.compatibility.minManagerVersion }),
  }
}

/**
 * Whether a plugin's latest approved version satisfies the optional
 * compatibility filters.
 *
 * A plugin with no approved version cannot satisfy a compatibility filter: it
 * has nothing to install. A plugin that declares *no* requirement for the thing
 * being filtered on is kept: an absent requirement is not an incompatible one,
 * and the client-side installer reads it the same way.
 */
function accepts(record: PluginSummaryRecord, query: PluginListQuery): boolean {
  const latest = record.latestApprovedVersion
  if (latest === null) return false
  const { dsh, minManagerVersion: manager } = latest.compatibility
  if (query.dsh !== undefined && dsh !== undefined && !satisfies(query.dsh, dsh)) return false
  if (query.manager !== undefined && manager !== undefined) {
    // `minManagerVersion` is a lower bound, not a range: the plugin needs a
    // manager at least this new. A plugin that declares no lower bound imposes no
    // manager requirement, so the filter must not drop it — the Host sends its
    // manager version on *every* catalog request, and reading "unpinned" as
    // "incompatible" would hide every plugin that never pinned one.
    const order = compareVersions(query.manager, manager)
    if (order === null || order < 0) return false
  }
  return true
}
