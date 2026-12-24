/**
 * Persistence contract (v2).
 *
 * Every module service takes this interface, and three adapters implement it:
 * Prisma (production), file-backed (local POC without PostgreSQL) and in-memory
 * (tests). One contract is what lets the API be tested without PostgreSQL while
 * the deployment keeps a real database.
 *
 * Module boundaries are enforced at the *service* seam — a route imports the
 * catalog or artifact service, never the repository — rather than by splitting
 * this interface per module: one transaction (publishing a version) crosses
 * several aggregates and needs one connection.
 */
import type {
  ArtifactRecord,
  ArtifactStatus,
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
  SubmissionStatus,
  UserRecord,
  VersionSource,
  VersionStatus,
} from '@/modules/types'

// ── inputs ────────────────────────────────────────────────────────────────

export interface NewArtifactInput {
  readonly type: ArtifactType
  readonly name: string
  readonly ownerId: string
  readonly displayName: string
  readonly shortDescription: string
  readonly longDescription: string | null
  readonly categoryId: string
  readonly license: string
  readonly licenseName: string | null
  readonly iconUrl: string | null
  readonly repositoryUrl: string | null
}

export interface ArtifactPatch {
  readonly displayName?: string
  readonly shortDescription?: string
  readonly longDescription?: string | null
  readonly categoryId?: string
  readonly license?: string
  readonly licenseName?: string | null
  readonly iconUrl?: string | null
  readonly repositoryUrl?: string | null
  readonly status?: ArtifactStatus
  readonly latestPublishedVersion?: string | null
  readonly updatedAt?: Date
}

export interface ArtifactListFilter {
  readonly type?: ArtifactType
  /** Restrict to one lifecycle state; the public catalog always asks for `active`. */
  readonly status?: ArtifactStatus
  readonly categoryId?: string
  /** Case-insensitive match on name, displayName, shortDescription, publisher name. */
  readonly q?: string
  readonly ownerId?: string
  /** Require at least one approved version (the public catalog sets this). */
  readonly hasApprovedVersion?: boolean
  readonly sort: 'name' | 'updated' | 'created'
  /** Omit for "every match" (compatibility-filtered reads). */
  readonly skip?: number
  readonly take?: number
}

export interface ArtifactListPage {
  readonly items: readonly ArtifactSummaryRecord[]
  readonly total: number
}

export interface NewVersionInput {
  readonly artifactId: string
  readonly version: string
  readonly releaseNotes: string | null
  readonly uploadId: string
  readonly artifactUrl: string
  readonly packageSize: number
  readonly sha512: string
  readonly manifest: Record<string, unknown>
  readonly compatibility: { readonly dsh?: string; readonly minManagerVersion?: string }
  readonly source: VersionSource | null
  readonly status: VersionStatus
  readonly submittedAt?: Date
}

export interface VersionPatch {
  readonly status?: VersionStatus
  readonly publishedAt?: Date | null
  readonly releaseNotes?: string | null
  readonly uploadId?: string
  readonly artifactUrl?: string
  readonly packageSize?: number
  readonly sha512?: string
  readonly manifest?: Record<string, unknown>
  readonly compatibility?: { readonly dsh?: string; readonly minManagerVersion?: string }
  readonly source?: VersionSource | null
}

export interface NewUploadInput {
  readonly id: string
  readonly ownerId: string
  readonly fileName: string
  readonly artifactUrl: string
  readonly sha512: string
  readonly size: number
  readonly kind?: 'package' | 'icon'
}

export interface UploadListFilter {
  readonly ownerId: string
  readonly skip: number
  readonly take: number
}

export interface NewSubmissionInput {
  readonly artifactId: string
  readonly versionId: string
  readonly submitterId: string
  readonly uploadId: string
  readonly status?: SubmissionStatus
  readonly metadata: SubmissionMetadata
}

export interface SubmissionPatch {
  readonly status?: SubmissionStatus
  readonly uploadId?: string
  readonly metadata?: SubmissionMetadata
  readonly updatedAt?: Date
}

export interface SubmissionListFilter {
  readonly status?: SubmissionStatus
  readonly q?: string
  /** Restrict to one submitter — the "my submissions" read. */
  readonly submitterId?: string
  /** Restrict to one artifact type — the admin queue filter. */
  readonly type?: ArtifactType
  readonly skip: number
  readonly take: number
}

export interface SubmissionListPage {
  readonly items: readonly SubmissionBundle[]
  readonly total: number
}

export interface NewReviewInput {
  readonly submissionId: string
  readonly reviewerId: string | null
  readonly decision: ReviewDecision
  readonly comment: string | null
}

export interface NewAuditInput {
  readonly actorId: string | null
  readonly action: string
  readonly targetType: string
  readonly targetId: string
  readonly metadata?: Record<string, unknown>
}

// ── contract ──────────────────────────────────────────────────────────────

export interface MarketplaceRepository {
  /** Liveness probe: resolves when the backing store answers. */
  ping(): Promise<void>

  // ── users ──────────────────────────────────────────────────────────────
  upsertUser(input: { externalId: string; displayName: string }): Promise<UserRecord>
  getUserById(id: string): Promise<UserRecord | null>
  listUsers(page: { skip: number; take: number }): Promise<{ items: readonly UserRecord[]; total: number }>

  // ── categories ─────────────────────────────────────────────────────────
  listCategories(): Promise<readonly CategoryRecord[]>
  getCategory(id: string): Promise<CategoryRecord | null>

  // ── artifacts ──────────────────────────────────────────────────────────
  createArtifact(input: NewArtifactInput): Promise<ArtifactRecord>
  getArtifactById(id: string): Promise<ArtifactRecord | null>
  getArtifactByTypeName(type: ArtifactType, name: string): Promise<ArtifactRecord | null>
  updateArtifact(id: string, patch: ArtifactPatch): Promise<ArtifactRecord>
  /** Hard-delete an artifact that never published a version (reservation release). */
  deleteArtifact(id: string): Promise<void>
  listArtifacts(filter: ArtifactListFilter): Promise<ArtifactListPage>
  /** Every match, ignoring pagination — used by compatibility-filtered queries. */
  listAllArtifactSummaries(filter: Omit<ArtifactListFilter, 'skip' | 'take'>): Promise<readonly ArtifactSummaryRecord[]>

  // ── versions ───────────────────────────────────────────────────────────
  createVersion(input: NewVersionInput): Promise<ArtifactVersionRecord>
  getVersion(artifactId: string, version: string): Promise<ArtifactVersionRecord | null>
  getVersionById(id: string): Promise<ArtifactVersionRecord | null>
  listVersions(artifactId: string): Promise<readonly ArtifactVersionRecord[]>
  /** Approved versions only, highest SemVer first. */
  listApprovedVersions(artifactId: string): Promise<readonly ArtifactVersionRecord[]>
  getLatestApprovedVersion(artifactId: string): Promise<ArtifactVersionRecord | null>
  updateVersion(id: string, patch: VersionPatch): Promise<ArtifactVersionRecord>

  // ── uploads ────────────────────────────────────────────────────────────
  createUpload(input: NewUploadInput): Promise<UploadRecordView>
  getUpload(id: string): Promise<UploadRecordView | null>
  listUploads(filter: UploadListFilter): Promise<{ items: readonly UploadRecordView[]; total: number }>
  /** Bind an upload to its single submission. */
  bindUpload(id: string, submissionId: string): Promise<UploadRecordView>

  // ── submissions ────────────────────────────────────────────────────────
  createSubmission(input: NewSubmissionInput): Promise<SubmissionRecord>
  getSubmission(id: string): Promise<SubmissionRecord | null>
  getSubmissionBundle(id: string): Promise<SubmissionBundle | null>
  listSubmissions(filter: SubmissionListFilter): Promise<SubmissionListPage>
  /** Every submission whose version belongs to the artifact, oldest first. */
  listSubmissionsByArtifact(artifactId: string): Promise<readonly SubmissionRecord[]>
  updateSubmission(id: string, patch: SubmissionPatch): Promise<SubmissionRecord>

  // ── reviews and audit ──────────────────────────────────────────────────
  createReview(input: NewReviewInput): Promise<ReviewRecord>
  listReviews(submissionId: string): Promise<readonly ReviewRecord[]>
  createAudit(input: NewAuditInput): Promise<AuditRecord>
  listAudit(target: { targetType: string; targetId: string }): Promise<readonly AuditRecord[]>

  /**
   * Run `fn` atomically. The Prisma adapter opens an interactive transaction;
   * the in-memory adapter snapshots and restores its state on failure.
   */
  transaction<T>(fn: (repository: MarketplaceRepository) => Promise<T>): Promise<T>
}

/** Upload view returned by the repository (identical shape to `UploadRecord`). */
export type UploadRecordView = import('@/modules/types').UploadRecord

/** Convenience: the role list a user row should carry, de-duplicated. */
export function normalizeRoles(roles: readonly Role[]): Role[] {
  return [...new Set(roles)]
}
