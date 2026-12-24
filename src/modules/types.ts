/**
 * Persistent domain entities — the shapes the repositories exchange.
 *
 * Records use lower-case lifecycle values (the API's vocabulary); adapters map
 * Prisma's upper-case enum values at their own boundary.
 */

export type Role = 'contributor' | 'reviewer' | 'admin'

export interface UserRecord {
  readonly id: string
  readonly externalId: string
  readonly displayName: string
  readonly roles: readonly Role[]
}

export interface CategoryRecord {
  readonly id: string
  readonly name: string
  readonly description: string | null
  readonly sortOrder: number
  readonly enabled: boolean
}

export type ArtifactType = 'plugin' | 'skill'
export type ArtifactStatus = 'active' | 'withdrawn'

export interface ArtifactRecord {
  readonly id: string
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
  readonly status: ArtifactStatus
  readonly latestPublishedVersion: string | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

export type VersionStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn'

export interface VersionSource {
  readonly kind: 'registry' | 'git' | 'local' | 'unknown'
  readonly reference?: string
}

export interface ArtifactVersionRecord {
  readonly id: string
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
  readonly submittedAt: Date
  readonly publishedAt: Date | null
}

export interface UploadRecord {
  readonly id: string
  readonly ownerId: string
  readonly fileName: string
  readonly artifactUrl: string
  readonly sha512: string
  readonly size: number
  readonly kind: 'package' | 'icon'
  readonly createdAt: Date
  readonly submissionId: string | null
}

export type SubmissionStatus = 'submitted' | 'under_review' | 'approved' | 'rejected' | 'withdrawn'

/** Everything the client asserted about the submission, kept for audit. */
export interface SubmissionMetadata {
  readonly displayName: string
  readonly shortDescription: string
  readonly longDescription?: string
  readonly categoryId: string
  readonly license: string
  readonly licenseName?: string
  readonly iconUrl?: string
  readonly repositoryUrl?: string
  readonly releaseNotes?: string
  readonly compatibility?: { readonly dsh?: string; readonly minManagerVersion?: string }
  readonly source?: VersionSource
  readonly artifactSize?: number
  readonly fileName?: string
}

export interface SubmissionRecord {
  readonly id: string
  readonly artifactId: string | null
  readonly versionId: string
  readonly submitterId: string
  readonly uploadId: string
  readonly status: SubmissionStatus
  readonly metadata: SubmissionMetadata
  readonly createdAt: Date
  readonly updatedAt: Date
}

export type ReviewDecision = 'approve' | 'reject' | 'withdraw' | 'request_changes'

export interface ReviewRecord {
  readonly id: string
  readonly submissionId: string
  readonly reviewerId: string | null
  readonly reviewerName?: string
  readonly decision: ReviewDecision
  readonly comment: string | null
  readonly createdAt: Date
}

export interface AuditRecord {
  readonly id: string
  readonly actorId: string | null
  readonly action: string
  readonly targetType: string
  readonly targetId: string
  readonly metadata: Record<string, unknown> | null
  readonly createdAt: Date
}

/** A submission joined with the rows its view needs. */
export interface SubmissionBundle {
  readonly submission: SubmissionRecord
  readonly version: ArtifactVersionRecord
  readonly artifact: ArtifactRecord
  readonly submitterName: string
  readonly reviews: readonly ReviewRecord[]
}

/**
 * A submission whose artifact or version was withdrawn is withdrawn even when
 * the row still carries its pre-withdrawal status (older snapshots predate the
 * status transition performed by the review service).
 */
export function effectiveSubmissionStatus(bundle: SubmissionBundle): SubmissionStatus {
  if (
    bundle.submission.status === 'withdrawn' ||
    bundle.artifact.status === 'withdrawn' ||
    bundle.version.status === 'withdrawn'
  ) {
    return 'withdrawn'
  }
  return bundle.submission.status
}

/** An artifact plus the facts a catalog card needs. */
export interface ArtifactSummaryRecord {
  readonly artifact: ArtifactRecord
  readonly publisherName: string
  readonly latestApprovedVersion: ArtifactVersionRecord | null
}
