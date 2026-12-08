/**
 * Persistence contract.
 *
 * Every module service takes this interface, and two adapters implement it: the
 * Prisma adapter used in production and the in-memory adapter the test suite and
 * the local UI loop run on. Keeping one contract is what lets the API be tested
 * without PostgreSQL while the deployment keeps a real database (spec §11).
 *
 * Module boundaries are enforced at the *service* seam — a route imports the
 * catalog or submission service, never the repository — rather than by splitting
 * this interface per module: one transaction (publishing a version) crosses
 * several aggregates and needs one connection.
 */
import type {
  AuditRecord,
  PluginRecord,
  PluginStatus,
  ReviewDecision,
  ReviewRecord,
  Role,
  SubmissionBundle,
  SubmissionMetadata,
  SubmissionRecord,
  SubmissionStatus,
  UserRecord,
  VersionRecord,
  VersionStatus,
  Visibility,
} from '@/modules/types'

/** A plugin plus the facts a catalog card needs. */
export interface PluginSummaryRecord {
  readonly plugin: PluginRecord
  readonly publisherName: string
  readonly latestApprovedVersion: VersionRecord | null
}

export interface PluginListFilter {
  readonly q?: string
  readonly category?: string
  /** Restrict to one lifecycle state; the public catalog always asks for ACTIVE. */
  readonly status?: PluginStatus
  readonly visibility?: Visibility
  /**
   * Restrict to plugins that have at least one approved version. The public
   * catalog sets this: a plugin that has never been approved has nothing a client
   * could install, so it must not appear as a card or a detail page.
   */
  readonly hasApprovedVersion?: boolean
  readonly sort: 'name' | 'updated' | 'created'
  readonly skip: number
  readonly take: number
}

export interface PluginListPage {
  readonly items: readonly PluginSummaryRecord[]
  readonly total: number
}

export interface SubmissionListFilter {
  readonly status?: SubmissionStatus
  readonly q?: string
  /** Restrict to one submitter — the "my submissions" read. */
  readonly submitterId?: string
  readonly skip: number
  readonly take: number
}

export interface SubmissionListPage {
  readonly items: readonly SubmissionBundle[]
  readonly total: number
}

export interface NewVersionInput {
  readonly pluginId: string
  readonly version: string
  readonly description: string | null
  readonly artifactUrl: string
  readonly sha512: string
  readonly artifactSize: number
  readonly manifest: Record<string, unknown>
  readonly compatibility: { readonly dsh?: string; readonly minManagerVersion?: string }
  readonly status: VersionStatus
}

export interface NewSubmissionInput {
  readonly pluginId: string | null
  readonly versionId: string
  readonly submitterId: string
  readonly artifactUrl: string
  readonly artifactSha: string
  readonly metadata: SubmissionMetadata
}

export interface NewPluginInput {
  readonly name: string
  readonly displayName: string
  readonly description: string
  readonly category: string
  readonly iconUrl: string | null
  readonly authorId: string
  readonly repositoryUrl: string | null
}

export interface MarketplaceRepository {
  // ── users ────────────────────────────────────────────────────────────────
  upsertUser(input: { externalId: string; displayName: string }): Promise<UserRecord>
  getUserById(id: string): Promise<UserRecord | null>
  listUsers(page: { skip: number; take: number }): Promise<{ items: readonly UserRecord[]; total: number }>

  // ── plugins ──────────────────────────────────────────────────────────────
  createPlugin(input: NewPluginInput): Promise<PluginRecord>
  getPluginByName(name: string): Promise<PluginRecord | null>
  getPluginById(id: string): Promise<PluginRecord | null>
  updatePlugin(
    id: string,
    patch: Partial<Pick<PluginRecord, 'displayName' | 'description' | 'iconUrl' | 'repositoryUrl' | 'category' | 'status' | 'visibility'>>,
  ): Promise<PluginRecord>
  listPlugins(filter: PluginListFilter): Promise<PluginListPage>
  /** Every match, ignoring pagination — used only by compatibility-filtered queries. */
  listAllPluginSummaries(filter: Omit<PluginListFilter, 'skip' | 'take'>): Promise<readonly PluginSummaryRecord[]>

  // ── versions ─────────────────────────────────────────────────────────────
  createVersion(input: NewVersionInput): Promise<VersionRecord>
  getVersion(pluginId: string, version: string): Promise<VersionRecord | null>
  getVersionById(id: string): Promise<VersionRecord | null>
  listVersions(pluginId: string): Promise<readonly VersionRecord[]>
  listApprovedVersions(pluginId: string): Promise<readonly VersionRecord[]>
  getLatestApprovedVersion(pluginId: string): Promise<VersionRecord | null>
  updateVersion(
    id: string,
    patch: Partial<Pick<VersionRecord, 'status' | 'publishedAt' | 'description' | 'artifactUrl' | 'sha512' | 'artifactSize'>>,
  ): Promise<VersionRecord>

  // ── submissions ──────────────────────────────────────────────────────────
  createSubmission(input: NewSubmissionInput): Promise<SubmissionRecord>
  getSubmissionBundle(id: string): Promise<SubmissionBundle | null>
  listSubmissions(filter: SubmissionListFilter): Promise<SubmissionListPage>
  updateSubmission(id: string, patch: { status: SubmissionStatus }): Promise<SubmissionRecord>
  /** Re-point a pending submission at a fresh artifact (resubmission). */
  replaceSubmissionArtifact(
    id: string,
    patch: { artifactUrl: string; artifactSha: string; artifactSize?: number },
  ): Promise<SubmissionRecord>

  // ── reviews and audit ────────────────────────────────────────────────────
  createReview(input: {
    submissionId: string
    reviewerId: string
    decision: ReviewDecision
    comment: string | null
  }): Promise<ReviewRecord>
  createAudit(input: {
    actorId: string | null
    action: string
    targetType: string
    targetId: string
    metadata?: Record<string, unknown>
  }): Promise<AuditRecord>
  listAudit(target: { targetType: string; targetId: string }): Promise<readonly AuditRecord[]>

  /**
   * Run `fn` atomically. The Prisma adapter opens an interactive transaction;
   * the in-memory adapter simply runs it, because its writes are synchronous
   * between awaits.
   */
  transaction<T>(fn: (repository: MarketplaceRepository) => Promise<T>): Promise<T>
}

/** Convenience: the role list a user row should carry, de-duplicated. */
export function normalizeRoles(roles: readonly Role[]): Role[] {
  return [...new Set(roles)]
}
