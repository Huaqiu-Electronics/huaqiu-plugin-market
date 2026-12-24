/**
 * Prisma repository (v2) — the production adapter for
 * {@link MarketplaceRepository}.
 *
 * Two rules live here and nowhere else:
 *
 * 1. **Publication is a transaction.** Approving a submission flips the version,
 *    the submission, writes the review and the audit row together; a crash
 *    between them would leave a version discoverable without a decision.
 * 2. **Immutability is enforced at the write.** An approved version row is never
 *    updated in place by any service except withdrawal; adapters only apply the
 *    patch they are handed.
 */
import { Prisma, PrismaClient } from '@prisma/client'
import { conflict } from '@/lib/errors'
import { compareVersions, maxVersion } from '@/lib/semver'
import type {
  ArtifactRecord,
  ArtifactSummaryRecord,
  ArtifactType,
  ArtifactVersionRecord,
  AuditRecord,
  CategoryRecord,
  ReviewDecision,
  ReviewRecord,
  Role,
  SubmissionBundle,
  SubmissionMetadata,
  SubmissionRecord,
  UserRecord,
  VersionSource,
  VersionStatus,
} from '@/modules/types'
import type {
  ArtifactListFilter,
  ArtifactListPage,
  ArtifactPatch,
  MarketplaceRepository,
  NewArtifactInput,
  NewAuditInput,
  NewReviewInput,
  NewSubmissionInput,
  NewUploadInput,
  NewVersionInput,
  SubmissionListFilter,
  SubmissionListPage,
  SubmissionPatch,
  UploadListFilter,
  UploadRecordView,
  VersionPatch,
} from './repository'

type Db = PrismaClient | Prisma.TransactionClient

// ── enum mapping ──────────────────────────────────────────────────────────

const toDbType = (type: ArtifactType): 'PLUGIN' | 'SKILL' => (type === 'plugin' ? 'PLUGIN' : 'SKILL')
const fromDbType = (value: string): ArtifactType => (value === 'SKILL' ? 'skill' : 'plugin')

const toDbVersionStatus = (status: VersionStatus): 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' => {
  switch (status) {
    case 'approved':
      return 'APPROVED'
    case 'rejected':
      return 'REJECTED'
    case 'withdrawn':
      return 'WITHDRAWN'
    default:
      return 'PENDING'
  }
}

const fromDbVersionStatus = (value: string): VersionStatus => {
  switch (value) {
    case 'APPROVED':
      return 'approved'
    case 'REJECTED':
      return 'rejected'
    case 'WITHDRAWN':
      return 'withdrawn'
    default:
      return 'pending'
  }
}

const toDbSubmissionStatus = (status: SubmissionRecord['status']): 'SUBMITTED' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' => {
  switch (status) {
    case 'under_review':
      return 'UNDER_REVIEW'
    case 'approved':
      return 'APPROVED'
    case 'rejected':
      return 'REJECTED'
    case 'withdrawn':
      return 'WITHDRAWN'
    default:
      return 'SUBMITTED'
  }
}

const fromDbSubmissionStatus = (value: string): SubmissionRecord['status'] => {
  switch (value) {
    case 'UNDER_REVIEW':
      return 'under_review'
    case 'APPROVED':
      return 'approved'
    case 'REJECTED':
      return 'rejected'
    case 'WITHDRAWN':
      return 'withdrawn'
    default:
      return 'submitted'
  }
}

const toDbDecision = (decision: ReviewDecision): 'APPROVE' | 'REJECT' | 'WITHDRAW' | 'REQUEST_CHANGES' => {
  switch (decision) {
    case 'approve':
      return 'APPROVE'
    case 'reject':
      return 'REJECT'
    case 'withdraw':
      return 'WITHDRAW'
    default:
      return 'REQUEST_CHANGES'
  }
}

const fromDbDecision = (value: string): ReviewDecision => {
  switch (value) {
    case 'APPROVE':
      return 'approve'
    case 'REJECT':
      return 'reject'
    case 'WITHDRAW':
      return 'withdraw'
    default:
      return 'request_changes'
  }
}

const KNOWN_ROLES: readonly Role[] = ['contributor', 'reviewer', 'admin']
const rolesOf = (values: readonly string[]): Role[] =>
  values.filter((value): value is Role => (KNOWN_ROLES as readonly string[]).includes(value))

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const sourceOf = (value: Prisma.JsonValue | null): VersionSource | null => {
  if (!isRecord(value)) return null
  const kind = value.kind
  if (kind !== 'registry' && kind !== 'git' && kind !== 'local' && kind !== 'unknown') return null
  return {
    kind,
    ...(typeof value.reference === 'string' ? { reference: value.reference } : {}),
  }
}

const compatibilityOf = (value: Prisma.JsonValue): ArtifactVersionRecord['compatibility'] => {
  const record = isRecord(value) ? value : {}
  return {
    ...(typeof record.dsh === 'string' ? { dsh: record.dsh } : {}),
    ...(typeof record.minManagerVersion === 'string' ? { minManagerVersion: record.minManagerVersion } : {}),
  }
}

const sourceInput = (source: VersionSource | null): Prisma.NullableJsonNullValueInput | Prisma.InputJsonValue =>
  source === null ? Prisma.DbNull : (source as unknown as Prisma.InputJsonValue)

// ── row mappers ───────────────────────────────────────────────────────────

function toUser(row: { id: string; externalId: string; displayName: string; roles: string[] }): UserRecord {
  return { id: row.id, externalId: row.externalId, displayName: row.displayName, roles: rolesOf(row.roles) }
}

function toCategory(row: {
  id: string
  name: string
  description: string | null
  sortOrder: number
  enabled: boolean
}): CategoryRecord {
  return { id: row.id, name: row.name, description: row.description, sortOrder: row.sortOrder, enabled: row.enabled }
}

interface ArtifactRow {
  id: string
  type: string
  name: string
  ownerId: string
  displayName: string
  shortDescription: string
  longDescription: string | null
  categoryId: string
  license: string
  licenseName: string | null
  iconUrl: string | null
  repositoryUrl: string | null
  status: string
  latestPublishedVersion: string | null
  createdAt: Date
  updatedAt: Date
}

function toArtifact(row: ArtifactRow): ArtifactRecord {
  return {
    id: row.id,
    type: fromDbType(row.type),
    name: row.name,
    ownerId: row.ownerId,
    displayName: row.displayName,
    shortDescription: row.shortDescription,
    longDescription: row.longDescription,
    categoryId: row.categoryId,
    license: row.license,
    licenseName: row.licenseName,
    iconUrl: row.iconUrl,
    repositoryUrl: row.repositoryUrl,
    status: row.status === 'WITHDRAWN' ? 'withdrawn' : 'active',
    latestPublishedVersion: row.latestPublishedVersion,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

interface VersionRow {
  id: string
  artifactId: string
  version: string
  releaseNotes: string | null
  uploadId: string
  artifactUrl: string
  packageSize: number
  sha512: string
  manifest: Prisma.JsonValue
  compatibility: Prisma.JsonValue
  source: Prisma.JsonValue | null
  status: string
  submittedAt: Date
  publishedAt: Date | null
}

function toVersion(row: VersionRow): ArtifactVersionRecord {
  return {
    id: row.id,
    artifactId: row.artifactId,
    version: row.version,
    releaseNotes: row.releaseNotes,
    uploadId: row.uploadId,
    artifactUrl: row.artifactUrl,
    packageSize: row.packageSize,
    sha512: row.sha512,
    manifest: isRecord(row.manifest) ? (row.manifest as Record<string, unknown>) : {},
    compatibility: compatibilityOf(row.compatibility),
    source: sourceOf(row.source),
    status: fromDbVersionStatus(row.status),
    submittedAt: row.submittedAt,
    publishedAt: row.publishedAt,
  }
}

function toUpload(row: {
  id: string
  ownerId: string
  fileName: string
  artifactUrl: string
  sha512: string
  size: number
  kind: string
  createdAt: Date
  submissionId: string | null
}): UploadRecordView {
  return {
    id: row.id,
    ownerId: row.ownerId,
    fileName: row.fileName,
    artifactUrl: row.artifactUrl,
    sha512: row.sha512,
    size: row.size,
    kind: row.kind === 'icon' ? 'icon' : 'package',
    createdAt: row.createdAt,
    submissionId: row.submissionId,
  }
}

function toSubmission(row: {
  id: string
  artifactId: string | null
  versionId: string
  submitterId: string
  uploadId: string
  status: string
  metadata: Prisma.JsonValue
  createdAt: Date
  updatedAt: Date
}): SubmissionRecord {
  return {
    id: row.id,
    artifactId: row.artifactId,
    versionId: row.versionId,
    submitterId: row.submitterId,
    uploadId: row.uploadId,
    status: fromDbSubmissionStatus(row.status),
    metadata: isRecord(row.metadata) ? (row.metadata as unknown as SubmissionMetadata) : ({} as SubmissionMetadata),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toReview(row: {
  id: string
  submissionId: string
  reviewerId: string | null
  decision: string
  comment: string | null
  createdAt: Date
  reviewer?: { displayName: string } | null
}): ReviewRecord {
  return {
    id: row.id,
    submissionId: row.submissionId,
    reviewerId: row.reviewerId,
    decision: fromDbDecision(row.decision),
    comment: row.comment,
    createdAt: row.createdAt,
    ...(row.reviewer === null || row.reviewer === undefined ? {} : { reviewerName: row.reviewer.displayName }),
  }
}

function toAudit(row: {
  id: string
  actorId: string | null
  action: string
  targetType: string
  targetId: string
  metadata: Prisma.JsonValue | null
  createdAt: Date
}): AuditRecord {
  return {
    id: row.id,
    actorId: row.actorId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: isRecord(row.metadata) ? (row.metadata as Record<string, unknown>) : null,
    createdAt: row.createdAt,
  }
}

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'

export function createPrismaRepository(client: Db = new PrismaClient()): MarketplaceRepository {
  const db = client

  const summaryOf = (row: ArtifactRow & { owner: { displayName: string }; versions: VersionRow[] }): ArtifactSummaryRecord => {
    const approved = row.versions.map(toVersion)
    return {
      artifact: toArtifact(row),
      publisherName: row.owner.displayName,
      latestApprovedVersion: maxVersion(approved) ?? null,
    }
  }

  const whereOf = (filter: Omit<ArtifactListFilter, 'skip' | 'take'>): Prisma.ArtifactWhereInput => {
    const query = filter.q?.trim()
    const where: Prisma.ArtifactWhereInput = {}
    if (filter.type !== undefined) where.type = toDbType(filter.type)
    if (filter.status !== undefined) where.status = filter.status === 'withdrawn' ? 'WITHDRAWN' : 'ACTIVE'
    if (filter.categoryId !== undefined) where.categoryId = filter.categoryId
    if (filter.ownerId !== undefined) where.ownerId = filter.ownerId
    if (filter.hasApprovedVersion === true) where.versions = { some: { status: 'APPROVED' } }
    if (query !== undefined && query !== '') {
      where.OR = [
        { name: { contains: query, mode: 'insensitive' } },
        { displayName: { contains: query, mode: 'insensitive' } },
        { shortDescription: { contains: query, mode: 'insensitive' } },
        { owner: { displayName: { contains: query, mode: 'insensitive' } } },
      ]
    }
    return where
  }

  const orderByOf = (sort: ArtifactListFilter['sort']): Prisma.ArtifactOrderByWithRelationInput =>
    sort === 'name' ? { name: 'asc' } : sort === 'created' ? { createdAt: 'desc' } : { updatedAt: 'desc' }

  const includeSummary = {
    owner: { select: { displayName: true } },
    versions: { where: { status: 'APPROVED' as const } },
  }

  const repository: MarketplaceRepository = {
    async ping() {
      await db.$queryRaw`SELECT 1`
    },

    // ── users ────────────────────────────────────────────────────────────
    async upsertUser(input) {
      const row = await db.user.upsert({
        where: { externalId: input.externalId },
        create: { externalId: input.externalId, displayName: input.displayName, roles: ['contributor'] },
        update: { displayName: input.displayName },
      })
      return toUser(row)
    },

    async getUserById(id) {
      const row = await db.user.findUnique({ where: { id } })
      return row === null ? null : toUser(row)
    },

    async listUsers(page) {
      const [rows, total] = await Promise.all([
        db.user.findMany({ orderBy: { displayName: 'asc' }, skip: page.skip, take: page.take }),
        db.user.count(),
      ])
      return { items: rows.map(toUser), total }
    },

    // ── categories ───────────────────────────────────────────────────────
    async listCategories() {
      const rows = await db.category.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] })
      return rows.map(toCategory)
    },

    async getCategory(id) {
      const row = await db.category.findUnique({ where: { id } })
      return row === null ? null : toCategory(row)
    },

    // ── artifacts ────────────────────────────────────────────────────────
    async createArtifact(input: NewArtifactInput) {
      try {
        const row = await db.artifact.create({
          data: {
            type: toDbType(input.type),
            name: input.name,
            ownerId: input.ownerId,
            displayName: input.displayName,
            shortDescription: input.shortDescription,
            longDescription: input.longDescription,
            categoryId: input.categoryId,
            license: input.license,
            licenseName: input.licenseName,
            iconUrl: input.iconUrl,
            repositoryUrl: input.repositoryUrl,
          },
        })
        return toArtifact(row)
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw conflict('an artifact with this type and name already exists', { type: input.type, name: input.name })
        }
        throw error
      }
    },

    async getArtifactById(id) {
      const row = await db.artifact.findUnique({ where: { id } })
      return row === null ? null : toArtifact(row)
    },

    async getArtifactByTypeName(type, name) {
      const row = await db.artifact.findUnique({ where: { type_name: { type: toDbType(type), name } } })
      return row === null ? null : toArtifact(row)
    },

    async updateArtifact(id: string, patch: ArtifactPatch) {
      const data: Prisma.ArtifactUpdateInput = {}
      if (patch.displayName !== undefined) data.displayName = patch.displayName
      if (patch.shortDescription !== undefined) data.shortDescription = patch.shortDescription
      if (patch.longDescription !== undefined) data.longDescription = patch.longDescription
      if (patch.categoryId !== undefined) data.category = { connect: { id: patch.categoryId } }
      if (patch.license !== undefined) data.license = patch.license
      if (patch.licenseName !== undefined) data.licenseName = patch.licenseName
      if (patch.iconUrl !== undefined) data.iconUrl = patch.iconUrl
      if (patch.repositoryUrl !== undefined) data.repositoryUrl = patch.repositoryUrl
      if (patch.status !== undefined) data.status = patch.status === 'withdrawn' ? 'WITHDRAWN' : 'ACTIVE'
      if (patch.latestPublishedVersion !== undefined) data.latestPublishedVersion = patch.latestPublishedVersion
      data.updatedAt = patch.updatedAt ?? new Date()
      const row = await db.artifact.update({ where: { id }, data })
      return toArtifact(row)
    },

    async deleteArtifact(id) {
      await db.artifact.deleteMany({ where: { id } })
    },

    async listArtifacts(filter: ArtifactListFilter): Promise<ArtifactListPage> {
      const where = whereOf(filter)
      const [rows, total] = await Promise.all([
        db.artifact.findMany({
          where,
          orderBy: orderByOf(filter.sort),
          skip: filter.skip ?? 0,
          ...(filter.take === undefined ? {} : { take: filter.take }),
          include: includeSummary,
        }),
        db.artifact.count({ where }),
      ])
      return { items: rows.map(summaryOf), total }
    },

    async listAllArtifactSummaries(filter) {
      const rows = await db.artifact.findMany({
        where: whereOf(filter),
        orderBy: orderByOf(filter.sort),
        include: includeSummary,
      })
      return rows.map(summaryOf)
    },

    // ── versions ─────────────────────────────────────────────────────────
    async createVersion(input: NewVersionInput) {
      try {
        const row = await db.artifactVersion.create({
          data: {
            artifactId: input.artifactId,
            version: input.version,
            releaseNotes: input.releaseNotes,
            uploadId: input.uploadId,
            artifactUrl: input.artifactUrl,
            packageSize: input.packageSize,
            sha512: input.sha512,
            manifest: input.manifest as Prisma.InputJsonValue,
            compatibility: input.compatibility as Prisma.InputJsonValue,
            source: sourceInput(input.source),
            status: toDbVersionStatus(input.status),
            ...(input.submittedAt === undefined ? {} : { submittedAt: input.submittedAt }),
          },
        })
        return toVersion(row)
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw conflict('this version already exists for the artifact', {
            artifactId: input.artifactId,
            version: input.version,
          })
        }
        throw error
      }
    },

    async getVersion(artifactId, version) {
      const row = await db.artifactVersion.findUnique({
        where: { artifactId_version: { artifactId, version } },
      })
      return row === null ? null : toVersion(row)
    },

    async getVersionById(id) {
      const row = await db.artifactVersion.findUnique({ where: { id } })
      return row === null ? null : toVersion(row)
    },

    async listVersions(artifactId) {
      const rows = await db.artifactVersion.findMany({ where: { artifactId } })
      return rows.map(toVersion).sort((a, b) => (compareVersions(b.version, a.version) ?? 0) || a.version.localeCompare(b.version))
    },

    async listApprovedVersions(artifactId) {
      const rows = await db.artifactVersion.findMany({ where: { artifactId, status: 'APPROVED' } })
      return rows.map(toVersion).sort((a, b) => (compareVersions(b.version, a.version) ?? 0) || a.version.localeCompare(b.version))
    },

    async getLatestApprovedVersion(artifactId) {
      const approved = await repository.listApprovedVersions(artifactId)
      return approved[0] ?? null
    },

    async updateVersion(id, patch: VersionPatch) {
      const data: Prisma.ArtifactVersionUncheckedUpdateInput = {}
      if (patch.status !== undefined) data.status = toDbVersionStatus(patch.status)
      if (patch.publishedAt !== undefined) data.publishedAt = patch.publishedAt
      if (patch.releaseNotes !== undefined) data.releaseNotes = patch.releaseNotes
      if (patch.uploadId !== undefined) data.uploadId = patch.uploadId
      if (patch.artifactUrl !== undefined) data.artifactUrl = patch.artifactUrl
      if (patch.packageSize !== undefined) data.packageSize = patch.packageSize
      if (patch.sha512 !== undefined) data.sha512 = patch.sha512
      if (patch.manifest !== undefined) data.manifest = patch.manifest as Prisma.InputJsonValue
      if (patch.compatibility !== undefined) data.compatibility = patch.compatibility as Prisma.InputJsonValue
      if (patch.source !== undefined) data.source = sourceInput(patch.source)
      const row = await db.artifactVersion.update({ where: { id }, data })
      return toVersion(row)
    },

    // ── uploads ──────────────────────────────────────────────────────────
    async createUpload(input: NewUploadInput) {
      const row = await db.upload.create({
        data: {
          id: input.id,
          ownerId: input.ownerId,
          fileName: input.fileName,
          artifactUrl: input.artifactUrl,
          sha512: input.sha512,
          size: input.size,
          kind: input.kind ?? 'package',
        },
      })
      return toUpload(row)
    },

    async getUpload(id) {
      const row = await db.upload.findUnique({ where: { id } })
      return row === null ? null : toUpload(row)
    },

    async listUploads(filter: UploadListFilter) {
      const where = { ownerId: filter.ownerId }
      const [rows, total] = await Promise.all([
        db.upload.findMany({ where, orderBy: { createdAt: 'desc' }, skip: filter.skip, take: filter.take }),
        db.upload.count({ where }),
      ])
      return { items: rows.map(toUpload), total }
    },

    async bindUpload(id, submissionId) {
      const row = await db.upload.update({ where: { id }, data: { submissionId } })
      return toUpload(row)
    },

    // ── submissions ──────────────────────────────────────────────────────
    async createSubmission(input: NewSubmissionInput) {
      const row = await db.submission.create({
        data: {
          artifactId: input.artifactId,
          versionId: input.versionId,
          submitterId: input.submitterId,
          uploadId: input.uploadId,
          status: toDbSubmissionStatus(input.status ?? 'submitted'),
          metadata: input.metadata as unknown as Prisma.InputJsonValue,
        },
      })
      return toSubmission(row)
    },

    async getSubmission(id) {
      const row = await db.submission.findUnique({ where: { id } })
      return row === null ? null : toSubmission(row)
    },

    async getSubmissionBundle(id) {
      const row = await db.submission.findUnique({
        where: { id },
        include: {
          version: true,
          artifact: true,
          submitter: { select: { displayName: true } },
          reviews: { include: { reviewer: { select: { displayName: true } } }, orderBy: { createdAt: 'asc' } },
        },
      })
      if (row === null) return null
      const artifactRow = row.artifact ?? (await db.artifact.findUnique({ where: { id: row.version.artifactId } }))
      if (artifactRow === null) return null
      return {
        submission: toSubmission(row),
        version: toVersion(row.version),
        artifact: toArtifact(artifactRow),
        submitterName: row.submitter.displayName,
        reviews: row.reviews.map(toReview),
      }
    },

    async listSubmissions(filter: SubmissionListFilter): Promise<SubmissionListPage> {
      const where: Prisma.SubmissionWhereInput = {}
      const AND: Prisma.SubmissionWhereInput[] = []
      if (filter.status === 'withdrawn') {
        AND.push({
          OR: [
            { status: 'WITHDRAWN' },
            { artifact: { status: 'WITHDRAWN' } },
            { version: { status: 'WITHDRAWN' } },
          ],
        })
      } else if (filter.status !== undefined) {
        AND.push(
          { status: toDbSubmissionStatus(filter.status) },
          { NOT: { status: 'WITHDRAWN' } },
          { NOT: { artifact: { status: 'WITHDRAWN' } } },
          { NOT: { version: { status: 'WITHDRAWN' } } },
        )
      }
      if (filter.submitterId !== undefined) AND.push({ submitterId: filter.submitterId })
      if (filter.type !== undefined) AND.push({ artifact: { type: toDbType(filter.type) } })
      const query = filter.q?.trim()
      if (query !== undefined && query !== '') {
        AND.push({
          OR: [
            { artifact: { name: { contains: query, mode: 'insensitive' } } },
            { artifact: { displayName: { contains: query, mode: 'insensitive' } } },
            { submitter: { displayName: { contains: query, mode: 'insensitive' } } },
          ],
        })
      }
      if (AND.length > 0) where.AND = AND
      const [rows, total] = await Promise.all([
        db.submission.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: filter.skip,
          take: filter.take,
          include: {
            version: true,
            artifact: true,
            submitter: { select: { displayName: true } },
            reviews: { include: { reviewer: { select: { displayName: true } } }, orderBy: { createdAt: 'asc' } },
          },
        }),
        db.submission.count({ where }),
      ])
      const items: SubmissionBundle[] = []
      for (const row of rows) {
        const artifactRow = row.artifact ?? (await db.artifact.findUnique({ where: { id: row.version.artifactId } }))
        if (artifactRow === null) continue
        items.push({
          submission: toSubmission(row),
          version: toVersion(row.version),
          artifact: toArtifact(artifactRow),
          submitterName: row.submitter.displayName,
          reviews: row.reviews.map(toReview),
        })
      }
      return { items, total }
    },

    async listSubmissionsByArtifact(artifactId: string): Promise<readonly SubmissionRecord[]> {
      const rows = await db.submission.findMany({
        where: { OR: [{ artifactId }, { version: { artifactId } }] },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
      return rows.map(toSubmission)
    },

    async updateSubmission(id, patch: SubmissionPatch) {
      const data: Prisma.SubmissionUncheckedUpdateInput = {}
      if (patch.status !== undefined) data.status = toDbSubmissionStatus(patch.status)
      if (patch.uploadId !== undefined) data.uploadId = patch.uploadId
      if (patch.metadata !== undefined) data.metadata = patch.metadata as unknown as Prisma.InputJsonValue
      if (patch.updatedAt !== undefined) data.updatedAt = patch.updatedAt
      const row = await db.submission.update({ where: { id }, data })
      return toSubmission(row)
    },

    // ── reviews and audit ────────────────────────────────────────────────
    async createReview(input: NewReviewInput) {
      const row = await db.review.create({
        data: {
          submissionId: input.submissionId,
          reviewerId: input.reviewerId,
          decision: toDbDecision(input.decision),
          comment: input.comment,
        },
        include: { reviewer: { select: { displayName: true } } },
      })
      return toReview(row)
    },

    async listReviews(submissionId) {
      const rows = await db.review.findMany({
        where: { submissionId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: { reviewer: { select: { displayName: true } } },
      })
      return rows.map(toReview)
    },

    async createAudit(input: NewAuditInput) {
      const row = await db.auditEvent.create({
        data: {
          actorId: input.actorId,
          action: input.action,
          targetType: input.targetType,
          targetId: input.targetId,
          ...(input.metadata === undefined ? {} : { metadata: input.metadata as Prisma.InputJsonValue }),
        },
      })
      return toAudit(row)
    },

    async listAudit(target) {
      const rows = await db.auditEvent.findMany({
        where: { targetType: target.targetType, targetId: target.targetId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
      return rows.map(toAudit)
    },

    // ── transactions ─────────────────────────────────────────────────────
    async transaction<T>(fn: (repo: MarketplaceRepository) => Promise<T>): Promise<T> {
      if (!('$transaction' in db)) {
        // Already inside an interactive transaction: Prisma has no nested
        // transactions, so share the same connection.
        return fn(repository)
      }
      return db.$transaction(async (tx) => fn(createPrismaRepository(tx)))
    },
  }

  return repository
}
