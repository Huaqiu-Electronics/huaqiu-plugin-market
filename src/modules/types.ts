/**
 * Persistent domain entities — the shapes the repositories exchange.
 *
 * These are deliberately separate from `src/contracts/*` (the wire shapes):
 * a record carries internal ids, statuses and audit facts that the public API
 * either omits or reshapes. Modules map record → contract, never the reverse.
 */

export type Role = 'contributor' | 'reviewer' | 'admin'

export interface UserRecord {
  readonly id: string
  readonly externalId: string
  readonly displayName: string
  readonly roles: readonly Role[]
}

export type PluginStatus = 'ACTIVE' | 'WITHDRAWN'
export type Visibility = 'PUBLIC' | 'PRIVATE'

export interface PluginRecord {
  readonly id: string
  readonly name: string
  readonly displayName: string
  readonly description: string
  readonly category: string
  readonly iconUrl: string | null
  readonly authorId: string
  readonly repositoryUrl: string | null
  readonly visibility: Visibility
  readonly status: PluginStatus
  readonly createdAt: Date
  readonly updatedAt: Date
}

export type VersionStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN'

export interface VersionRecord {
  readonly id: string
  readonly pluginId: string
  readonly version: string
  readonly description: string | null
  readonly artifactUrl: string
  readonly sha512: string
  readonly artifactSize: number
  readonly manifest: Record<string, unknown>
  readonly compatibility: { readonly dsh?: string; readonly minManagerVersion?: string }
  readonly status: VersionStatus
  readonly createdAt: Date
  readonly publishedAt: Date | null
}

export type SubmissionStatus = 'SUBMITTED' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN'

export interface SubmissionRecord {
  readonly id: string
  readonly pluginId: string | null
  readonly versionId: string
  readonly submitterId: string
  readonly artifactUrl: string
  readonly artifactSha: string
  readonly metadata: SubmissionMetadata
  readonly status: SubmissionStatus
  readonly createdAt: Date
  readonly updatedAt: Date
}

/** Everything the client asserted about the submission, kept for audit. */
export interface SubmissionMetadata {
  readonly displayName: string
  readonly description: string
  readonly category: string
  readonly iconUrl?: string
  readonly repositoryUrl?: string
  readonly releaseNotes?: string
  readonly compatibility?: { readonly dsh?: string; readonly minManagerVersion?: string }
  readonly source?: { readonly kind: string; readonly reference?: string }
  readonly artifactSize?: number
}

export type ReviewDecision = 'APPROVE' | 'REJECT' | 'WITHDRAW' | 'REQUEST_CHANGES'

export interface ReviewRecord {
  readonly id: string
  readonly submissionId: string
  readonly reviewerId: string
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
  readonly version: VersionRecord
  readonly plugin: PluginRecord | null
  readonly submitterName: string
  readonly reviews: readonly ReviewRecord[]
}
