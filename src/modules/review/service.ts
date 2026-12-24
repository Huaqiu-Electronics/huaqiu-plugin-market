/**
 * Review service: the administrative decisions, and the audit trail they leave.
 *
 * Review history is append-only — a rejection is followed by a resubmission of
 * the same submission (new bytes, same id), never by editing the old decision.
 * Every state change here happens inside one transaction with its review row and
 * audit row, so "approved without a decision" and "decided without a status" are
 * both impossible.
 */
import type {
  SubmissionListQuery,
  SubmissionListResult,
  SubmissionView,
} from '@/contracts'
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import { conflict, forbidden, invalidInput, notFound } from '@/lib/errors'
import { compareVersions } from '@/lib/semver'
import { isAdmin, requireActor, requireRole, type Actor } from '../identity/service'
import { toSubmissionView } from '../artifacts/service'
import type { ArtifactType, SubmissionBundle } from '../types'

export interface WithdrawResult {
  readonly id: string
  readonly type: ArtifactType
  readonly name: string
  readonly version?: string
  readonly status: 'withdrawn'
}

export interface ReleaseResult {
  readonly type: ArtifactType
  readonly name: string
  readonly status: 'released'
}

export interface ReviewService {
  queue(query: SubmissionListQuery, actor: Actor | null): Promise<SubmissionListResult>
  getSubmission(id: string, actor: Actor | null): Promise<SubmissionView>
  approve(id: string, input: { comment?: string }, actor: Actor | null): Promise<SubmissionView>
  reject(id: string, input: { reason: string }, actor: Actor | null): Promise<SubmissionView>
  withdrawArtifact(id: string, input: { reason?: string }, actor: Actor | null): Promise<WithdrawResult>
  withdrawArtifactVersion(
    id: string,
    version: string,
    input: { reason?: string },
    actor: Actor | null,
  ): Promise<WithdrawResult>
  releaseReservation(type: ArtifactType, name: string, actor: Actor | null): Promise<ReleaseResult>
}

export interface ReviewServiceOptions {
  readonly repository: MarketplaceRepository
  readonly now?: () => Date
}

export function createReviewService(options: ReviewServiceOptions): ReviewService {
  const { repository } = options
  const clock = options.now ?? (() => new Date())

  const loadBundle = async (id: string): Promise<SubmissionBundle> => {
    const bundle = await repository.getSubmissionBundle(id)
    if (bundle === null) throw notFound('no such submission')
    return bundle
  }

  const reviewerRow = async (actor: Actor) =>
    repository.upsertUser({ externalId: actor.externalId, displayName: actor.displayName })

  const markWithdrawn = async (
    tx: MarketplaceRepository,
    submission: { id: string; status: string },
    reviewerId: string,
    reason: string | null,
    now: Date,
  ): Promise<void> => {
    if (submission.status === 'withdrawn') return
    await tx.updateSubmission(submission.id, { status: 'withdrawn', updatedAt: now })
    await tx.createReview({
      submissionId: submission.id,
      reviewerId,
      decision: 'withdraw',
      comment: reason,
    })
  }

  return {
    async queue(query: SubmissionListQuery, actor: Actor | null): Promise<SubmissionListResult> {
      requireRole(actor, 'reviewer')
      const result = await repository.listSubmissions({
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.q === undefined || query.q.trim() === '' ? {} : { q: query.q.trim() }),
        ...(query.type === undefined ? {} : { type: query.type }),
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      })
      return {
        items: result.items.map(toSubmissionView),
        page: query.page,
        pageSize: query.pageSize,
        total: result.total,
        totalPages: Math.max(1, Math.ceil(result.total / query.pageSize)),
      }
    },

    async getSubmission(id: string, actor: Actor | null): Promise<SubmissionView> {
      requireRole(actor, 'reviewer')
      return toSubmissionView(await loadBundle(id))
    },

    async approve(id: string, input, actor: Actor | null): Promise<SubmissionView> {
      const caller = requireRole(actor, 'reviewer')
      const reviewer = await reviewerRow(caller)
      const now = clock()

      await repository.transaction(async (tx) => {
        const bundle = await tx.getSubmissionBundle(id)
        if (bundle === null) throw notFound('no such submission')
        if (bundle.artifact.status === 'withdrawn') {
          throw conflict('this artifact is withdrawn', { reason: 'artifact_withdrawn' })
        }
        if (bundle.submission.status === 'approved' || bundle.version.status === 'approved') {
          throw conflict('this version is already published', { reason: 'version_published' })
        }
        if (bundle.submission.status === 'rejected' || bundle.submission.status === 'withdrawn') {
          throw conflict('a rejected or withdrawn submission cannot be approved; a resubmission is required', {
            status: bundle.submission.status,
          })
        }
        if (bundle.submission.status !== 'submitted' && bundle.submission.status !== 'under_review') {
          throw conflict('the submission is in a state that cannot be approved', {
            status: bundle.submission.status,
          })
        }
        if (bundle.version.status !== 'pending') {
          throw conflict('the version is in a state that cannot be approved', {
            versionStatus: bundle.version.status,
            reason: bundle.version.status === 'withdrawn' ? 'version_published' : undefined,
          })
        }

        const published = await tx.updateVersion(bundle.version.id, { status: 'approved', publishedAt: now })
        await tx.updateSubmission(id, { status: 'approved', updatedAt: now })
        const previous = bundle.artifact.latestPublishedVersion
        const nextLatest =
          previous === null || (compareVersions(published.version, previous) ?? 0) > 0
            ? published.version
            : previous
        await tx.updateArtifact(bundle.artifact.id, { latestPublishedVersion: nextLatest, updatedAt: now })
        await tx.createReview({
          submissionId: id,
          reviewerId: reviewer.id,
          decision: 'approve',
          comment: input.comment === undefined || input.comment.trim() === '' ? null : input.comment.trim(),
        })
        await tx.createAudit({
          actorId: reviewer.id,
          action: 'submission.approved',
          targetType: 'submission',
          targetId: id,
          metadata: {
            artifactId: bundle.artifact.id,
            type: bundle.artifact.type,
            name: bundle.artifact.name,
            version: bundle.version.version,
            sha512: bundle.version.sha512,
          },
        })
      })

      return toSubmissionView(await loadBundle(id))
    },

    async reject(id: string, input, actor: Actor | null): Promise<SubmissionView> {
      const caller = requireRole(actor, 'reviewer')
      const reviewer = await reviewerRow(caller)
      const reason = input.reason.trim()
      if (reason.length < 3) throw invalidInput('a rejection needs a reason of at least 3 characters')
      if (reason.length > 4000) throw invalidInput('a rejection reason must be at most 4,000 characters')
      const now = clock()

      await repository.transaction(async (tx) => {
        const bundle = await tx.getSubmissionBundle(id)
        if (bundle === null) throw notFound('no such submission')
        if (bundle.submission.status === 'approved' || bundle.version.status === 'approved') {
          throw conflict('a published version cannot be rejected; withdraw it instead', {
            reason: 'version_published',
          })
        }
        if (bundle.submission.status === 'rejected') {
          throw conflict('this submission was already rejected; a resubmission is required', {
            status: 'rejected',
          })
        }
        if (bundle.submission.status === 'withdrawn' || bundle.version.status === 'withdrawn') {
          throw conflict('this submission was withdrawn', { status: 'withdrawn' })
        }
        if (bundle.submission.status !== 'submitted' && bundle.submission.status !== 'under_review') {
          throw conflict('the submission is in a state that cannot be rejected', {
            status: bundle.submission.status,
          })
        }

        await tx.updateVersion(bundle.version.id, { status: 'rejected', publishedAt: null })
        await tx.updateSubmission(id, { status: 'rejected', updatedAt: now })
        await tx.createReview({
          submissionId: id,
          reviewerId: reviewer.id,
          decision: 'reject',
          comment: reason,
        })
        await tx.createAudit({
          actorId: reviewer.id,
          action: 'submission.rejected',
          targetType: 'submission',
          targetId: id,
          metadata: {
            artifactId: bundle.artifact.id,
            type: bundle.artifact.type,
            name: bundle.artifact.name,
            version: bundle.version.version,
            reason,
          },
        })
      })

      return toSubmissionView(await loadBundle(id))
    },

    async withdrawArtifact(id: string, input, actor: Actor | null): Promise<WithdrawResult> {
      const caller = requireActor(actor)
      if (!isAdmin(caller)) throw forbidden('withdrawing an artifact requires the admin role')
      const admin = await reviewerRow(caller)
      const now = clock()
      const reason = input.reason === undefined || input.reason.trim() === '' ? null : input.reason.trim()

      const artifact = await repository.transaction(async (tx) => {
        const current = await tx.getArtifactById(id)
        if (current === null) throw notFound('no such artifact')
        if (current.status === 'withdrawn') {
          throw conflict('this artifact is already withdrawn', { reason: 'artifact_withdrawn' })
        }
        await tx.updateArtifact(current.id, { status: 'withdrawn', updatedAt: now })
        const submissions = await tx.listSubmissionsByArtifact(current.id)
        for (const submission of submissions) {
          if (submission.status !== 'withdrawn') {
            await markWithdrawn(tx, submission, admin.id, reason, now)
          }
        }
        await tx.createAudit({
          actorId: admin.id,
          action: 'artifact.withdrawn',
          targetType: 'artifact',
          targetId: current.id,
          metadata: {
            type: current.type,
            name: current.name,
            ...(reason === null ? {} : { reason }),
          },
        })
        return current
      })

      return { id: artifact.id, type: artifact.type, name: artifact.name, status: 'withdrawn' }
    },

    async withdrawArtifactVersion(id: string, version: string, input, actor: Actor | null): Promise<WithdrawResult> {
      const caller = requireActor(actor)
      if (!isAdmin(caller)) throw forbidden('withdrawing a version requires the admin role')
      const admin = await reviewerRow(caller)
      const now = clock()
      const reason = input.reason === undefined || input.reason.trim() === '' ? null : input.reason.trim()

      const result = await repository.transaction(async (tx) => {
        const artifact = await tx.getArtifactById(id)
        if (artifact === null) throw notFound('no such artifact')
        const row = await tx.getVersion(artifact.id, version)
        if (row === null) throw notFound('no such version')
        if (row.status === 'withdrawn') {
          throw conflict('this version is already withdrawn', { reason: 'version_published' })
        }
        if (row.status !== 'approved') {
          throw conflict('only a published version can be withdrawn', { status: row.status })
        }
        // The only permitted transition on a published version is withdrawal.
        await tx.updateVersion(row.id, { status: 'withdrawn' })
        const remaining = await tx.listApprovedVersions(artifact.id)
        const submissions = await tx.listSubmissionsByArtifact(artifact.id)
        for (const submission of submissions) {
          if (submission.versionId === row.id || remaining.length === 0) {
            await markWithdrawn(tx, submission, admin.id, reason, now)
          }
        }
        await tx.updateArtifact(artifact.id, {
          latestPublishedVersion: remaining[0]?.version ?? null,
          ...(remaining.length === 0 ? { status: 'withdrawn' as const } : {}),
          updatedAt: now,
        })
        await tx.createAudit({
          actorId: admin.id,
          action: 'version.withdrawn',
          targetType: 'version',
          targetId: row.id,
          metadata: {
            artifactId: artifact.id,
            type: artifact.type,
            name: artifact.name,
            version: row.version,
            ...(reason === null ? {} : { reason }),
          },
        })
        return { artifact, version: row.version }
      })

      return {
        id: result.artifact.id,
        type: result.artifact.type,
        name: result.artifact.name,
        version: result.version,
        status: 'withdrawn',
      }
    },

    async releaseReservation(type: ArtifactType, name: string, actor: Actor | null): Promise<ReleaseResult> {
      const caller = requireActor(actor)
      if (!isAdmin(caller)) throw forbidden('releasing a name reservation requires the admin role')
      const admin = await reviewerRow(caller)

      await repository.transaction(async (tx) => {
        const artifact = await tx.getArtifactByTypeName(type, name)
        if (artifact === null) throw notFound('no such artifact name reservation')
        const versions = await tx.listVersions(artifact.id)
        const everPublished =
          artifact.latestPublishedVersion !== null ||
          versions.some(
            (row) => row.status === 'approved' || (row.status === 'withdrawn' && row.publishedAt !== null),
          )
        if (everPublished) {
          throw conflict('a published artifact identity cannot be released; withdraw it instead', {
            reason: 'version_published',
          })
        }
        await tx.deleteArtifact(artifact.id)
        await tx.createAudit({
          actorId: admin.id,
          action: 'reservation.released',
          targetType: 'artifact',
          targetId: artifact.id,
          metadata: { type, name },
        })
      })

      return { type, name, status: 'released' }
    },
  }
}
