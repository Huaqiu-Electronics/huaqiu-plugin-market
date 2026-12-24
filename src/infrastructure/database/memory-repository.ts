/**
 * In-memory repository (v2).
 *
 * The adapter the test suite and the local UI loop run on: no PostgreSQL, no
 * migrations, and every write synchronous between awaits so a test can assert
 * the exact state a request produced. It implements the same contract as the
 * Prisma adapter, which is what keeps tests honest about production behaviour
 * (ordering, visibility, uniqueness, transaction rollback).
 */
import { conflict } from '@/lib/errors'
import { compareVersions, maxVersion } from '@/lib/semver'
import { CATEGORY_SEED } from '@/modules/categories/seed'
import { effectiveSubmissionStatus } from '@/modules/types'
import type {
  ArtifactRecord,
  ArtifactSummaryRecord,
  ArtifactVersionRecord,
  AuditRecord,
  CategoryRecord,
  ReviewRecord,
  Role,
  SubmissionBundle,
  SubmissionRecord,
  UserRecord,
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

export interface MemoryState {
  users: UserRecord[]
  categories: CategoryRecord[]
  artifacts: ArtifactRecord[]
  versions: ArtifactVersionRecord[]
  uploads: UploadRecordView[]
  submissions: SubmissionRecord[]
  reviews: ReviewRecord[]
  audits: AuditRecord[]
  sequence: number
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

export interface MemoryRepository extends MarketplaceRepository {
  /** Direct read access for assertions. */
  readonly __state: MemoryState
  /** Re-seed categories after a test wipes them. */
  seedCategories(): void
}

export function createMemoryRepository(): MemoryRepository {
  const state: MemoryState = {
    users: [],
    categories: [],
    artifacts: [],
    versions: [],
    uploads: [],
    submissions: [],
    reviews: [],
    audits: [],
    sequence: 0,
  }

  const seedCategories = (): void => {
    state.categories = CATEGORY_SEED.map(clone)
  }
  seedCategories()

  const nextId = (prefix: string): string => {
    state.sequence += 1
    return `${prefix}_${state.sequence.toString(36)}`
  }

  const userById = (id: string): UserRecord | undefined => state.users.find((user) => user.id === id)

  const approvedOf = (artifactId: string): ArtifactVersionRecord[] =>
    state.versions.filter((version) => version.artifactId === artifactId && version.status === 'approved')

  const latestApprovedOf = (artifactId: string): ArtifactVersionRecord | null =>
    maxVersion(approvedOf(artifactId)) ?? null

  const summaryOf = (artifact: ArtifactRecord): ArtifactSummaryRecord => ({
    artifact: clone(artifact),
    publisherName: userById(artifact.ownerId)?.displayName ?? 'unknown',
    latestApprovedVersion: clone(latestApprovedOf(artifact.id)),
  })

  const versionIdsOfArtifact = (artifactId: string): Set<string> =>
    new Set(state.versions.filter((version) => version.artifactId === artifactId).map((version) => version.id))

  const removeArtifactRows = (artifactId: string): void => {
    const versionIds = versionIdsOfArtifact(artifactId)
    const submissionIds = new Set(
      state.submissions.filter((submission) => versionIds.has(submission.versionId)).map((submission) => submission.id),
    )
    state.reviews = state.reviews.filter((review) => !submissionIds.has(review.submissionId))
    state.submissions = state.submissions.filter((submission) => !submissionIds.has(submission.id))
    state.versions = state.versions.filter((version) => !versionIds.has(version.id))
    state.artifacts = state.artifacts.filter((artifact) => artifact.id !== artifactId)
  }

  const bundleOf = (submission: SubmissionRecord): SubmissionBundle | null => {
    const version = state.versions.find((candidate) => candidate.id === submission.versionId)
    if (version === undefined) return null
    const artifact = state.artifacts.find((candidate) => candidate.id === version.artifactId)
    if (artifact === undefined) return null
    const submitter = userById(submission.submitterId)
    const reviews = state.reviews
      .filter((review) => review.submissionId === submission.id)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .map((review) => ({
        ...clone(review),
        reviewerName: review.reviewerId === null ? undefined : userById(review.reviewerId)?.displayName,
      }))
    return {
      submission: clone(submission),
      version: clone(version),
      artifact: clone(artifact),
      submitterName: submitter?.displayName ?? 'unknown',
      reviews,
    }
  }

  const matchesArtifactFilter = (record: ArtifactSummaryRecord, filter: Omit<ArtifactListFilter, 'skip' | 'take'>): boolean => {
    const { artifact } = record
    if (filter.type !== undefined && artifact.type !== filter.type) return false
    if (filter.status !== undefined && artifact.status !== filter.status) return false
    if (filter.categoryId !== undefined && artifact.categoryId !== filter.categoryId) return false
    if (filter.ownerId !== undefined && artifact.ownerId !== filter.ownerId) return false
    if (filter.hasApprovedVersion === true && record.latestApprovedVersion === null) return false
    const query = filter.q?.trim().toLowerCase()
    if (query !== undefined && query !== '') {
      const haystack = [artifact.name, artifact.displayName, artifact.shortDescription, record.publisherName]
      if (!haystack.some((value) => value.toLowerCase().includes(query))) return false
    }
    return true
  }

  const sortSummaries = (records: ArtifactSummaryRecord[], sort: ArtifactListFilter['sort']): ArtifactSummaryRecord[] => {
    switch (sort) {
      case 'name':
        return records.sort((a, b) => a.artifact.name.localeCompare(b.artifact.name))
      case 'created':
        return records.sort((a, b) => b.artifact.createdAt.getTime() - a.artifact.createdAt.getTime())
      case 'updated':
      default:
        return records.sort((a, b) => b.artifact.updatedAt.getTime() - a.artifact.updatedAt.getTime())
    }
  }

  const repository: MemoryRepository = {
    __state: state,
    seedCategories,

    async ping() {},

    // ── users ────────────────────────────────────────────────────────────
    async upsertUser(input) {
      const existing = state.users.find((user) => user.externalId === input.externalId)
      if (existing !== undefined) {
        const updated: UserRecord = { ...existing, displayName: input.displayName }
        state.users = state.users.map((user) => (user.id === existing.id ? updated : user))
        return clone(updated)
      }
      const created: UserRecord = {
        id: nextId('usr'),
        externalId: input.externalId,
        displayName: input.displayName,
        roles: ['contributor'] as readonly Role[],
      }
      state.users.push(created)
      return clone(created)
    },

    async getUserById(id) {
      const user = userById(id)
      return user === undefined ? null : clone(user)
    },

    async listUsers(page) {
      const items = [...state.users]
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
        .slice(page.skip, page.skip + page.take)
        .map(clone)
      return { items, total: state.users.length }
    },

    // ── categories ───────────────────────────────────────────────────────
    async listCategories() {
      return [...state.categories].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)).map(clone)
    },

    async getCategory(id) {
      const category = state.categories.find((candidate) => candidate.id === id)
      return category === undefined ? null : clone(category)
    },

    // ── artifacts ────────────────────────────────────────────────────────
    async createArtifact(input: NewArtifactInput) {
      if (state.artifacts.some((artifact) => artifact.type === input.type && artifact.name === input.name)) {
        throw conflict('an artifact with this type and name already exists', { type: input.type, name: input.name })
      }
      const now = new Date()
      const created: ArtifactRecord = {
        id: nextId('art'),
        type: input.type,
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
        status: 'active',
        latestPublishedVersion: null,
        createdAt: now,
        updatedAt: now,
      }
      state.artifacts.push(created)
      return clone(created)
    },

    async getArtifactById(id) {
      const artifact = state.artifacts.find((candidate) => candidate.id === id)
      return artifact === undefined ? null : clone(artifact)
    },

    async getArtifactByTypeName(type, name) {
      const artifact = state.artifacts.find((candidate) => candidate.type === type && candidate.name === name)
      return artifact === undefined ? null : clone(artifact)
    },

    async updateArtifact(id, patch: ArtifactPatch) {
      const existing = state.artifacts.find((candidate) => candidate.id === id)
      if (existing === undefined) throw conflict('no such artifact', { id })
      const updated: ArtifactRecord = {
        ...existing,
        ...(patch.displayName === undefined ? {} : { displayName: patch.displayName }),
        ...(patch.shortDescription === undefined ? {} : { shortDescription: patch.shortDescription }),
        ...(patch.longDescription === undefined ? {} : { longDescription: patch.longDescription }),
        ...(patch.categoryId === undefined ? {} : { categoryId: patch.categoryId }),
        ...(patch.license === undefined ? {} : { license: patch.license }),
        ...(patch.licenseName === undefined ? {} : { licenseName: patch.licenseName }),
        ...(patch.iconUrl === undefined ? {} : { iconUrl: patch.iconUrl }),
        ...(patch.repositoryUrl === undefined ? {} : { repositoryUrl: patch.repositoryUrl }),
        ...(patch.status === undefined ? {} : { status: patch.status }),
        ...(patch.latestPublishedVersion === undefined ? {} : { latestPublishedVersion: patch.latestPublishedVersion }),
        updatedAt: patch.updatedAt ?? new Date(),
      }
      state.artifacts = state.artifacts.map((artifact) => (artifact.id === id ? updated : artifact))
      return clone(updated)
    },

    async deleteArtifact(id) {
      if (!state.artifacts.some((artifact) => artifact.id === id)) return
      removeArtifactRows(id)
    },

    async listArtifacts(filter: ArtifactListFilter): Promise<ArtifactListPage> {
      const all = sortSummaries(
        state.artifacts.map(summaryOf).filter((record) => matchesArtifactFilter(record, filter)),
        filter.sort,
      )
      const start = filter.skip ?? 0
      const items = filter.take === undefined ? all.slice(start) : all.slice(start, start + filter.take)
      return { items, total: all.length }
    },

    async listAllArtifactSummaries(filter) {
      return sortSummaries(
        state.artifacts.map(summaryOf).filter((record) => matchesArtifactFilter(record, filter)),
        filter.sort,
      )
    },

    // ── versions ─────────────────────────────────────────────────────────
    async createVersion(input: NewVersionInput) {
      if (state.versions.some((version) => version.artifactId === input.artifactId && version.version === input.version)) {
        throw conflict('this version already exists for the artifact', {
          artifactId: input.artifactId,
          version: input.version,
        })
      }
      const created: ArtifactVersionRecord = {
        id: nextId('ver'),
        artifactId: input.artifactId,
        version: input.version,
        releaseNotes: input.releaseNotes,
        uploadId: input.uploadId,
        artifactUrl: input.artifactUrl,
        packageSize: input.packageSize,
        sha512: input.sha512,
        manifest: clone(input.manifest),
        compatibility: { ...input.compatibility },
        source: input.source === null ? null : clone(input.source),
        status: input.status,
        submittedAt: input.submittedAt ?? new Date(),
        publishedAt: null,
      }
      state.versions.push(created)
      return clone(created)
    },

    async getVersion(artifactId, version) {
      const row = state.versions.find((candidate) => candidate.artifactId === artifactId && candidate.version === version)
      return row === undefined ? null : clone(row)
    },

    async getVersionById(id) {
      const row = state.versions.find((candidate) => candidate.id === id)
      return row === undefined ? null : clone(row)
    },

    async listVersions(artifactId) {
      return state.versions
        .filter((version) => version.artifactId === artifactId)
        .sort((a, b) => (compareVersions(b.version, a.version) ?? 0) || a.version.localeCompare(b.version))
        .map(clone)
    },

    async listApprovedVersions(artifactId) {
      return approvedOf(artifactId)
        .sort((a, b) => (compareVersions(b.version, a.version) ?? 0) || a.version.localeCompare(b.version))
        .map(clone)
    },

    async getLatestApprovedVersion(artifactId) {
      const latest = latestApprovedOf(artifactId)
      return latest === null ? null : clone(latest)
    },

    async updateVersion(id, patch: VersionPatch) {
      const existing = state.versions.find((candidate) => candidate.id === id)
      if (existing === undefined) throw conflict('no such version', { id })
      const updated: ArtifactVersionRecord = {
        ...existing,
        ...(patch.status === undefined ? {} : { status: patch.status }),
        ...(patch.publishedAt === undefined ? {} : { publishedAt: patch.publishedAt }),
        ...(patch.releaseNotes === undefined ? {} : { releaseNotes: patch.releaseNotes }),
        ...(patch.uploadId === undefined ? {} : { uploadId: patch.uploadId }),
        ...(patch.artifactUrl === undefined ? {} : { artifactUrl: patch.artifactUrl }),
        ...(patch.packageSize === undefined ? {} : { packageSize: patch.packageSize }),
        ...(patch.sha512 === undefined ? {} : { sha512: patch.sha512 }),
        ...(patch.manifest === undefined ? {} : { manifest: clone(patch.manifest) }),
        ...(patch.compatibility === undefined ? {} : { compatibility: { ...patch.compatibility } }),
        ...(patch.source === undefined ? {} : { source: patch.source === null ? null : clone(patch.source) }),
      }
      state.versions = state.versions.map((version) => (version.id === id ? updated : version))
      return clone(updated)
    },

    // ── uploads ──────────────────────────────────────────────────────────
    async createUpload(input: NewUploadInput) {
      if (state.uploads.some((upload) => upload.id === input.id)) {
        throw conflict('an upload with this id already exists', { id: input.id })
      }
      const created: UploadRecordView = {
        id: input.id,
        ownerId: input.ownerId,
        fileName: input.fileName,
        artifactUrl: input.artifactUrl,
        sha512: input.sha512,
        size: input.size,
        kind: input.kind ?? 'package',
        createdAt: new Date(),
        submissionId: null,
      }
      state.uploads.push(created)
      return clone(created)
    },

    async getUpload(id) {
      const upload = state.uploads.find((candidate) => candidate.id === id)
      return upload === undefined ? null : clone(upload)
    },

    async listUploads(filter: UploadListFilter) {
      const matching = state.uploads
        .filter((upload) => upload.ownerId === filter.ownerId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      return {
        items: matching.slice(filter.skip, filter.skip + filter.take).map(clone),
        total: matching.length,
      }
    },

    async bindUpload(id, submissionId) {
      const existing = state.uploads.find((upload) => upload.id === id)
      if (existing === undefined) throw conflict('no such upload', { id })
      const updated: UploadRecordView = { ...existing, submissionId }
      state.uploads = state.uploads.map((upload) => (upload.id === id ? updated : upload))
      return clone(updated)
    },

    // ── submissions ──────────────────────────────────────────────────────
    async createSubmission(input: NewSubmissionInput) {
      const now = new Date()
      const created: SubmissionRecord = {
        id: nextId('sub'),
        artifactId: input.artifactId,
        versionId: input.versionId,
        submitterId: input.submitterId,
        uploadId: input.uploadId,
        status: input.status ?? 'submitted',
        metadata: clone(input.metadata),
        createdAt: now,
        updatedAt: now,
      }
      state.submissions.push(created)
      return clone(created)
    },

    async getSubmission(id) {
      const submission = state.submissions.find((candidate) => candidate.id === id)
      return submission === undefined ? null : clone(submission)
    },

    async getSubmissionBundle(id) {
      const submission = state.submissions.find((candidate) => candidate.id === id)
      if (submission === undefined) return null
      return bundleOf(submission)
    },

    async listSubmissions(filter: SubmissionListFilter): Promise<SubmissionListPage> {
      const query = filter.q?.trim().toLowerCase()
      const bundles = state.submissions
        .map(bundleOf)
        .filter((bundle): bundle is SubmissionBundle => bundle !== null)
        .filter((bundle) => filter.status === undefined || effectiveSubmissionStatus(bundle) === filter.status)
        .filter((bundle) => filter.submitterId === undefined || bundle.submission.submitterId === filter.submitterId)
        .filter((bundle) => filter.type === undefined || bundle.artifact.type === filter.type)
        .filter((bundle) => {
          if (query === undefined || query === '') return true
          return (
            bundle.artifact.name.toLowerCase().includes(query) ||
            bundle.artifact.displayName.toLowerCase().includes(query) ||
            bundle.submission.metadata.displayName.toLowerCase().includes(query)
          )
        })
        .sort(
          (a, b) =>
            b.submission.createdAt.getTime() - a.submission.createdAt.getTime() ||
            b.submission.id.localeCompare(a.submission.id),
        )
      const page = bundles.slice(filter.skip, filter.skip + filter.take)
      return { items: page, total: bundles.length }
    },

    async listSubmissionsByArtifact(artifactId) {
      return state.submissions
        .filter((submission) => {
          if (submission.artifactId === artifactId) return true
          const version = state.versions.find((candidate) => candidate.id === submission.versionId)
          return version?.artifactId === artifactId
        })
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
        .map(clone)
    },

    async updateSubmission(id, patch: SubmissionPatch) {
      const existing = state.submissions.find((candidate) => candidate.id === id)
      if (existing === undefined) throw conflict('no such submission', { id })
      const updated: SubmissionRecord = {
        ...existing,
        ...(patch.status === undefined ? {} : { status: patch.status }),
        ...(patch.uploadId === undefined ? {} : { uploadId: patch.uploadId }),
        ...(patch.metadata === undefined ? {} : { metadata: clone(patch.metadata) }),
        updatedAt: patch.updatedAt ?? new Date(),
      }
      state.submissions = state.submissions.map((submission) => (submission.id === id ? updated : submission))
      return clone(updated)
    },

    // ── reviews and audit ────────────────────────────────────────────────
    async createReview(input: NewReviewInput) {
      const created: ReviewRecord = {
        id: nextId('rev'),
        submissionId: input.submissionId,
        reviewerId: input.reviewerId,
        decision: input.decision,
        comment: input.comment,
        createdAt: new Date(),
      }
      state.reviews.push(created)
      return clone(created)
    },

    async listReviews(submissionId) {
      return state.reviews
        .filter((review) => review.submissionId === submissionId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
        .map(clone)
    },

    async createAudit(input: NewAuditInput) {
      const created: AuditRecord = {
        id: nextId('aud'),
        actorId: input.actorId,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        metadata: input.metadata === undefined ? null : clone(input.metadata),
        createdAt: new Date(),
      }
      state.audits.push(created)
      return clone(created)
    },

    async listAudit(target) {
      return state.audits
        .filter((audit) => audit.targetType === target.targetType && audit.targetId === target.targetId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
        .map(clone)
    },

    // ── transactions ─────────────────────────────────────────────────────
    async transaction<T>(fn: (repo: MarketplaceRepository) => Promise<T>): Promise<T> {
      const snapshot = clone(state)
      try {
        return await fn(repository)
      } catch (error) {
        // Roll back every mutation the failed transaction managed to apply.
        state.users = snapshot.users
        state.categories = snapshot.categories
        state.artifacts = snapshot.artifacts
        state.versions = snapshot.versions
        state.uploads = snapshot.uploads
        state.submissions = snapshot.submissions
        state.reviews = snapshot.reviews
        state.audits = snapshot.audits
        state.sequence = snapshot.sequence
        throw error
      }
    },
  }

  return repository
}
