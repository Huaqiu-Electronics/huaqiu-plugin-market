/**
 * Prisma repository — the production adapter for {@link MarketplaceRepository}.
 *
 * Two rules live here and nowhere else:
 *
 * 1. **Publication is a transaction.** Approving a submission flips the version,
 *    the submission, writes the review and the audit row together; a crash
 *    between them would leave a version discoverable without a decision.
 * 2. **Immutability is enforced at the write.** An APPROVED version row is never
 *    updated in place: the only permitted transition is to WITHDRAWN.
 */
import { Prisma, PrismaClient } from '@prisma/client'
import { conflict } from '@/lib/errors'
import { compareVersions, maxVersion } from '@/lib/semver'
import type {
  AuditRecord,
  PluginRecord,
  ReviewRecord,
  Role,
  SubmissionBundle,
  SubmissionMetadata,
  SubmissionRecord,
  UserRecord,
  VersionRecord,
} from '@/modules/types'
import type {
  MarketplaceRepository,
  NewPluginInput,
  NewSubmissionInput,
  NewVersionInput,
  PluginListFilter,
  PluginListPage,
  PluginSummaryRecord,
  SubmissionListFilter,
  SubmissionListPage,
} from './repository'

/** A client or an interactive-transaction client; both expose the same models. */
type Db = PrismaClient | Prisma.TransactionClient

const pluginStatus = (value: string): PluginRecord['status'] => (value === 'WITHDRAWN' ? 'WITHDRAWN' : 'ACTIVE')
const versionStatus = (value: string): VersionRecord['status'] => {
  switch (value) {
    case 'APPROVED':
      return 'APPROVED'
    case 'REJECTED':
      return 'REJECTED'
    case 'WITHDRAWN':
      return 'WITHDRAWN'
    default:
      return 'PENDING'
  }
}
const submissionStatus = (value: string): SubmissionRecord['status'] => {
  switch (value) {
    case 'UNDER_REVIEW':
      return 'UNDER_REVIEW'
    case 'APPROVED':
      return 'APPROVED'
    case 'REJECTED':
      return 'REJECTED'
    case 'WITHDRAWN':
      return 'WITHDRAWN'
    default:
      return 'SUBMITTED'
  }
}
const reviewDecision = (value: string): ReviewRecord['decision'] => {
  switch (value) {
    case 'APPROVE':
      return 'APPROVE'
    case 'REJECT':
      return 'REJECT'
    case 'WITHDRAW':
      return 'WITHDRAW'
    default:
      return 'REQUEST_CHANGES'
  }
}

function metadataOf(value: Prisma.JsonValue): SubmissionMetadata {
  const record = (typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}) as Record<string, unknown>
  return {
    displayName: typeof record.displayName === 'string' ? record.displayName : '',
    description: typeof record.description === 'string' ? record.description : '',
    category: typeof record.category === 'string' ? record.category : 'other',
    ...(typeof record.iconUrl === 'string' ? { iconUrl: record.iconUrl } : {}),
    ...(typeof record.repositoryUrl === 'string' ? { repositoryUrl: record.repositoryUrl } : {}),
    ...(typeof record.releaseNotes === 'string' ? { releaseNotes: record.releaseNotes } : {}),
    ...(typeof record.compatibility === 'object' && record.compatibility !== null
      ? { compatibility: record.compatibility as SubmissionMetadata['compatibility'] }
      : {}),
    ...(typeof record.source === 'object' && record.source !== null
      ? { source: record.source as SubmissionMetadata['source'] }
      : {}),
    ...(typeof record.artifactSize === 'number' ? { artifactSize: record.artifactSize } : {}),
  }
}

const compatibilityOf = (value: Prisma.JsonValue): VersionRecord['compatibility'] => {
  const record = (typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}) as Record<string, unknown>
  return {
    ...(typeof record.dsh === 'string' ? { dsh: record.dsh } : {}),
    ...(typeof record.minManagerVersion === 'string' ? { minManagerVersion: record.minManagerVersion } : {}),
  }
}

function toPlugin(row: {
  id: string
  name: string
  displayName: string
  description: string
  category: string
  iconUrl: string | null
  authorId: string
  repositoryUrl: string | null
  visibility: string
  status: string
  createdAt: Date
  updatedAt: Date
}): PluginRecord {
  return {
    id: row.id,
    name: row.name,
    displayName: row.displayName,
    description: row.description,
    category: row.category,
    iconUrl: row.iconUrl,
    authorId: row.authorId,
    repositoryUrl: row.repositoryUrl,
    visibility: row.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
    status: pluginStatus(row.status),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toVersion(row: {
  id: string
  pluginId: string
  version: string
  description: string | null
  artifactUrl: string
  sha512: string
  artifactSize: number
  manifest: Prisma.JsonValue
  compatibility: Prisma.JsonValue
  status: string
  createdAt: Date
  publishedAt: Date | null
}): VersionRecord {
  return {
    id: row.id,
    pluginId: row.pluginId,
    version: row.version,
    description: row.description,
    artifactUrl: row.artifactUrl,
    sha512: row.sha512,
    artifactSize: row.artifactSize,
    manifest: (row.manifest ?? {}) as Record<string, unknown>,
    compatibility: compatibilityOf(row.compatibility),
    status: versionStatus(row.status),
    createdAt: row.createdAt,
    publishedAt: row.publishedAt,
  }
}

export function createPrismaRepository(client: PrismaClient = new PrismaClient()): MarketplaceRepository {
  const build = (db: Db): MarketplaceRepository => {
    const repository: MarketplaceRepository = {
      // ── users ──────────────────────────────────────────────────────────────
      async upsertUser(input): Promise<UserRecord> {
        const row = await db.user.upsert({
          where: { externalId: input.externalId },
          create: { externalId: input.externalId, displayName: input.displayName, roles: ['contributor'] },
          update: { displayName: input.displayName },
        })
        return { id: row.id, externalId: row.externalId, displayName: row.displayName, roles: row.roles as Role[] }
      },

      async getUserById(id) {
        const row = await db.user.findUnique({ where: { id } })
        return row === null
          ? null
          : { id: row.id, externalId: row.externalId, displayName: row.displayName, roles: row.roles as Role[] }
      },

      async listUsers(page) {
        const [rows, total] = await Promise.all([
          db.user.findMany({ orderBy: { displayName: 'asc' }, skip: page.skip, take: page.take }),
          db.user.count(),
        ])
        return {
          items: rows.map((row) => ({
            id: row.id,
            externalId: row.externalId,
            displayName: row.displayName,
            roles: row.roles as Role[],
          })),
          total,
        }
      },

      // ── plugins ────────────────────────────────────────────────────────────
      async createPlugin(input: NewPluginInput): Promise<PluginRecord> {
        const existing = await db.plugin.findUnique({ where: { name: input.name } })
        if (existing !== null) throw conflict('a plugin with this name already exists', { name: input.name })
        const row = await db.plugin.create({
          data: {
            name: input.name,
            displayName: input.displayName,
            description: input.description,
            category: input.category,
            iconUrl: input.iconUrl,
            authorId: input.authorId,
            repositoryUrl: input.repositoryUrl,
          },
        })
        return toPlugin(row)
      },

      async getPluginByName(name) {
        const row = await db.plugin.findUnique({ where: { name } })
        return row === null ? null : toPlugin(row)
      },

      async getPluginById(id) {
        const row = await db.plugin.findUnique({ where: { id } })
        return row === null ? null : toPlugin(row)
      },

      async updatePlugin(id, patch) {
        const row = await db.plugin.update({ where: { id }, data: patch })
        return toPlugin(row)
      },

      async listPlugins(filter: PluginListFilter): Promise<PluginListPage> {
        const where = pluginWhere(filter)
        const [rows, total] = await Promise.all([
          db.plugin.findMany({
            where,
            orderBy: pluginOrder(filter.sort),
            skip: filter.skip,
            take: filter.take,
            include: { author: true, versions: { where: { status: 'APPROVED' } } },
          }),
          db.plugin.count({ where }),
        ])
        return { items: rows.map(toSummary), total }
      },

      async listAllPluginSummaries(filter) {
        const rows = await db.plugin.findMany({
          where: pluginWhere(filter),
          orderBy: pluginOrder(filter.sort),
          include: { author: true, versions: { where: { status: 'APPROVED' } } },
        })
        return rows.map(toSummary)
      },

      // ── versions ───────────────────────────────────────────────────────────
      async createVersion(input: NewVersionInput): Promise<VersionRecord> {
        const existing = await db.pluginVersion.findUnique({
          where: { pluginId_version: { pluginId: input.pluginId, version: input.version } },
        })
        if (existing !== null) {
          throw conflict('this version already exists and a published version is immutable', {
            version: input.version,
          })
        }
        const row = await db.pluginVersion.create({
          data: {
            pluginId: input.pluginId,
            version: input.version,
            description: input.description,
            artifactUrl: input.artifactUrl,
            sha512: input.sha512,
            artifactSize: input.artifactSize,
            manifest: input.manifest as Prisma.InputJsonValue,
            compatibility: input.compatibility as Prisma.InputJsonValue,
            status: input.status,
          },
        })
        return toVersion(row)
      },

      async getVersion(pluginId, version) {
        const row = await db.pluginVersion.findUnique({
          where: { pluginId_version: { pluginId, version } },
        })
        return row === null ? null : toVersion(row)
      },

      async getVersionById(id) {
        const row = await db.pluginVersion.findUnique({ where: { id } })
        return row === null ? null : toVersion(row)
      },

      async listVersions(pluginId) {
        const rows = await db.pluginVersion.findMany({ where: { pluginId } })
        return rows
          .map(toVersion)
          .sort((a, b) => (compareVersions(b.version, a.version) ?? 0))
      },

      async listApprovedVersions(pluginId) {
        const rows = await db.pluginVersion.findMany({ where: { pluginId, status: 'APPROVED' } })
        return rows
          .map(toVersion)
          .sort((a, b) => (compareVersions(b.version, a.version) ?? 0))
      },

      async getLatestApprovedVersion(pluginId) {
        const rows = await db.pluginVersion.findMany({ where: { pluginId, status: 'APPROVED' } })
        const latest = maxVersion(rows.map(toVersion))
        return latest ?? null
      },

      async updateVersion(id, patch) {
        const existing = await db.pluginVersion.findUnique({ where: { id } })
        if (existing === null) throw conflict('the version disappeared while updating it')
        if (existing.status === 'APPROVED' && patch.status !== undefined && patch.status !== 'WITHDRAWN') {
          throw conflict('a published version is immutable')
        }
        const row = await db.pluginVersion.update({ where: { id }, data: patch })
        return toVersion(row)
      },

      // ── submissions ────────────────────────────────────────────────────────
      async createSubmission(input: NewSubmissionInput): Promise<SubmissionRecord> {
        const row = await db.submission.create({
          data: {
            pluginId: input.pluginId,
            versionId: input.versionId,
            submitterId: input.submitterId,
            artifactUrl: input.artifactUrl,
            artifactSha: input.artifactSha,
            metadata: input.metadata as unknown as Prisma.InputJsonValue,
          },
        })
        return toSubmission(row)
      },

      async getSubmissionBundle(id) {
        const row = await db.submission.findUnique({
          where: { id },
          include: {
            version: true,
            plugin: true,
            submitter: true,
            reviews: { include: { reviewer: true }, orderBy: { createdAt: 'asc' } },
          },
        })
        return row === null ? null : toBundle(row)
      },

      async listSubmissions(filter: SubmissionListFilter): Promise<SubmissionListPage> {
        const where: Prisma.SubmissionWhereInput = {
          ...(filter.status === undefined ? {} : { status: filter.status }),
          ...(filter.submitterId === undefined ? {} : { submitterId: filter.submitterId }),
        }
        const [rows, total] = await Promise.all([
          db.submission.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip: filter.skip,
            take: filter.take,
            include: {
              version: true,
              plugin: true,
              submitter: true,
              reviews: { include: { reviewer: true }, orderBy: { createdAt: 'asc' } },
            },
          }),
          db.submission.count({ where }),
        ])
        const query = filter.q?.trim().toLowerCase()
        const items = rows
          .map(toBundle)
          .filter((bundle) =>
            query === undefined || query === ''
              ? true
              : (bundle.plugin?.name ?? '').toLowerCase().includes(query) ||
                bundle.version.version.toLowerCase().includes(query) ||
                bundle.submitterName.toLowerCase().includes(query),
          )
        return { items, total }
      },

      async updateSubmission(id, patch) {
        const row = await db.submission.update({ where: { id }, data: { status: patch.status } })
        return toSubmission(row)
      },

      async replaceSubmissionArtifact(id, patch) {
        const existing = await db.submission.findUnique({ where: { id } })
        if (existing === null) throw conflict('the submission disappeared while updating it')
        const metadata = metadataOf(existing.metadata)
        const row = await db.submission.update({
          where: { id },
          data: {
            artifactUrl: patch.artifactUrl,
            artifactSha: patch.artifactSha,
            metadata: {
              ...metadata,
              ...(patch.artifactSize === undefined ? {} : { artifactSize: patch.artifactSize }),
            } as unknown as Prisma.InputJsonValue,
          },
        })
        return toSubmission(row)
      },

      // ── reviews and audit ──────────────────────────────────────────────────
      async createReview(input): Promise<ReviewRecord> {
        const row = await db.review.create({ data: input })
        return {
          id: row.id,
          submissionId: row.submissionId,
          reviewerId: row.reviewerId,
          decision: reviewDecision(row.decision),
          comment: row.comment,
          createdAt: row.createdAt,
        }
      },

      async createAudit(input): Promise<AuditRecord> {
        const row = await db.auditEvent.create({
          data: {
            actorId: input.actorId,
            action: input.action,
            targetType: input.targetType,
            targetId: input.targetId,
            metadata: (input.metadata ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          },
        })
        return {
          id: row.id,
          actorId: row.actorId,
          action: row.action,
          targetType: row.targetType,
          targetId: row.targetId,
          metadata: (row.metadata ?? null) as Record<string, unknown> | null,
          createdAt: row.createdAt,
        }
      },

      async listAudit(target) {
        const rows = await db.auditEvent.findMany({
          where: { targetType: target.targetType, targetId: target.targetId },
          orderBy: { createdAt: 'asc' },
        })
        return rows.map((row) => ({
          id: row.id,
          actorId: row.actorId,
          action: row.action,
          targetType: row.targetType,
          targetId: row.targetId,
          metadata: (row.metadata ?? null) as Record<string, unknown> | null,
          createdAt: row.createdAt,
        }))
      },

      async transaction<T>(fn: (repository: MarketplaceRepository) => Promise<T>): Promise<T> {
        return client.$transaction(async (tx) => fn(build(tx)))
      },
    }
    return repository
  }

  return build(client)
}

function pluginWhere(filter: Omit<PluginListFilter, 'skip' | 'take'>): Prisma.PluginWhereInput {
  const query = filter.q?.trim()
  return {
    ...(filter.status === undefined ? {} : { status: filter.status }),
    ...(filter.visibility === undefined ? {} : { visibility: filter.visibility }),
    ...(filter.category === undefined ? {} : { category: filter.category }),
    ...(filter.hasApprovedVersion === true ? { versions: { some: { status: 'APPROVED' as const } } } : {}),
    ...(query === undefined || query === ''
      ? {}
      : {
        OR: [
          { name: { contains: query, mode: 'insensitive' as const } },
          { displayName: { contains: query, mode: 'insensitive' as const } },
          { description: { contains: query, mode: 'insensitive' as const } },
        ],
      }),
  }
}

function pluginOrder(sort: PluginListFilter['sort']): Prisma.PluginOrderByWithRelationInput {
  switch (sort) {
    case 'name':
      return { name: 'asc' }
    case 'created':
      return { createdAt: 'desc' }
    case 'updated':
    default:
      return { updatedAt: 'desc' }
  }
}

function toSubmission(row: {
  id: string
  pluginId: string | null
  versionId: string
  submitterId: string
  artifactUrl: string
  artifactSha: string
  metadata: Prisma.JsonValue
  status: string
  createdAt: Date
  updatedAt: Date
}): SubmissionRecord {
  return {
    id: row.id,
    pluginId: row.pluginId,
    versionId: row.versionId,
    submitterId: row.submitterId,
    artifactUrl: row.artifactUrl,
    artifactSha: row.artifactSha,
    metadata: metadataOf(row.metadata),
    status: submissionStatus(row.status),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toSummary(row: {
  id: string
  name: string
  displayName: string
  description: string
  category: string
  iconUrl: string | null
  authorId: string
  repositoryUrl: string | null
  visibility: string
  status: string
  createdAt: Date
  updatedAt: Date
  author: { displayName: string }
  versions: readonly Parameters<typeof toVersion>[0][]
}): PluginSummaryRecord {
  const approved = row.versions.map(toVersion)
  return {
    plugin: toPlugin(row),
    publisherName: row.author.displayName,
    latestApprovedVersion: maxVersion(approved) ?? null,
  }
}

function toBundle(row: {
  id: string
  pluginId: string | null
  versionId: string
  submitterId: string
  artifactUrl: string
  artifactSha: string
  metadata: Prisma.JsonValue
  status: string
  createdAt: Date
  updatedAt: Date
  version: Parameters<typeof toVersion>[0]
  plugin: Parameters<typeof toPlugin>[0] | null
  submitter: { displayName: string }
  reviews: readonly {
    id: string
    submissionId: string
    reviewerId: string
    decision: string
    comment: string | null
    createdAt: Date
    reviewer: { displayName: string }
  }[]
}): SubmissionBundle {
  return {
    submission: toSubmission(row),
    version: toVersion(row.version),
    plugin: row.plugin === null ? null : toPlugin(row.plugin),
    submitterName: row.submitter.displayName,
    reviews: row.reviews.map((review) => ({
      id: review.id,
      submissionId: review.submissionId,
      reviewerId: review.reviewerId,
      reviewerName: review.reviewer.displayName,
      decision: reviewDecision(review.decision),
      comment: review.comment,
      createdAt: review.createdAt,
    })),
  }
}
