/**
 * Review service: the administrative decisions, and the audit trail they leave.
 *
 * Review history is append-only — a rejection is followed by a new submission,
 * never by editing the old decision (spec §4). Every state change here happens
 * inside one transaction with its review row and audit row, so "approved without
 * a decision" and "decided without a status" are both impossible.
 */
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import type { SubmissionListQuery, SubmissionListResult, SubmissionView } from '@/contracts'
import { conflict, forbidden, notFound } from '@/lib/errors'
import { isAdmin, requireActor, requireRole, type Actor } from '../identity/service'
import type { SubmissionBundle } from '../types'
import { persistedSubmissionStatus } from '../status-map'
import { toSubmissionView } from '../submissions/service'

export interface ReviewService {
  queue(query: SubmissionListQuery, actor: Actor | null): Promise<SubmissionListResult>
  approve(id: string, input: { comment?: string }, actor: Actor | null): Promise<SubmissionView>
  reject(id: string, input: { reason: string }, actor: Actor | null): Promise<SubmissionView>
  withdrawPlugin(name: string, input: { reason?: string }, actor: Actor | null): Promise<{ name: string; status: 'withdrawn' }>
  withdrawVersion(
    name: string,
    version: string,
    input: { reason?: string },
    actor: Actor | null,
  ): Promise<{ name: string; version: string; status: 'withdrawn' }>
}

export function createReviewService(repository: MarketplaceRepository): ReviewService {
  const loadBundle = async (id: string): Promise<SubmissionBundle> => {
    const bundle = await repository.getSubmissionBundle(id)
    if (bundle === null) throw notFound('no such submission')
    return bundle
  }

  const reviewerRow = async (actor: Actor) =>
    repository.upsertUser({ externalId: actor.externalId, displayName: actor.displayName })

  return {
    async queue(query: SubmissionListQuery, actor: Actor | null): Promise<SubmissionListResult> {
      requireRole(actor, 'reviewer')
      const page = await repository.listSubmissions({
        ...(query.status === undefined ? {} : { status: persistedSubmissionStatus(query.status) }),
        ...(query.q === undefined ? {} : { q: query.q }),
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      })
      return {
        items: page.items.map(toSubmissionView),
        page: query.page,
        pageSize: query.pageSize,
        total: page.total,
        totalPages: Math.max(1, Math.ceil(page.total / query.pageSize)),
      }
    },

    async approve(id: string, input, actor: Actor | null): Promise<SubmissionView> {
      const caller = requireRole(actor, 'reviewer')
      const reviewer = await reviewerRow(caller)

      await repository.transaction(async (tx) => {
        const bundle = await tx.getSubmissionBundle(id)
        if (bundle === null) throw notFound('no such submission')
        if (bundle.version.status === 'APPROVED' || bundle.submission.status === 'APPROVED') {
          throw conflict('this version is already published')
        }
        if (bundle.submission.status === 'REJECTED' || bundle.submission.status === 'WITHDRAWN') {
          throw conflict('a rejected or withdrawn submission cannot be approved; a new submission is required', {
            status: bundle.submission.status.toLowerCase(),
          })
        }
        if (bundle.submission.status === 'UNDER_REVIEW' || bundle.submission.status === 'SUBMITTED') {
          await tx.updateVersion(bundle.version.id, { status: 'APPROVED', publishedAt: new Date() })
          await tx.updateSubmission(id, { status: 'APPROVED' })
          await tx.createReview({
            submissionId: id,
            reviewerId: reviewer.id,
            decision: 'APPROVE',
            comment: input.comment ?? null,
          })
          await tx.createAudit({
            actorId: reviewer.id,
            action: 'submission.approved',
            targetType: 'submission',
            targetId: id,
            metadata: {
              name: bundle.plugin?.name ?? null,
              version: bundle.version.version,
              sha512: bundle.submission.artifactSha,
            },
          })
          return
        }
        throw conflict('the submission is in a state that cannot be approved')
      })

      return toSubmissionView(await loadBundle(id))
    },

    async reject(id: string, input, actor: Actor | null): Promise<SubmissionView> {
      const caller = requireRole(actor, 'reviewer')
      const reviewer = await reviewerRow(caller)

      await repository.transaction(async (tx) => {
        const bundle = await tx.getSubmissionBundle(id)
        if (bundle === null) throw notFound('no such submission')
        if (bundle.version.status === 'APPROVED' || bundle.submission.status === 'APPROVED') {
          throw conflict('a published version cannot be rejected; withdraw it instead')
        }
        if (bundle.submission.status === 'REJECTED') throw conflict('this submission was already rejected')
        await tx.updateVersion(bundle.version.id, { status: 'REJECTED', publishedAt: null })
        await tx.updateSubmission(id, { status: 'REJECTED' })
        await tx.createReview({
          submissionId: id,
          reviewerId: reviewer.id,
          decision: 'REJECT',
          comment: input.reason,
        })
        await tx.createAudit({
          actorId: reviewer.id,
          action: 'submission.rejected',
          targetType: 'submission',
          targetId: id,
          metadata: { name: bundle.plugin?.name ?? null, version: bundle.version.version, reason: input.reason },
        })
      })

      return toSubmissionView(await loadBundle(id))
    },

    async withdrawPlugin(name, input, actor) {
      const caller = requireActor(actor)
      if (!isAdmin(caller)) throw forbidden('withdrawing a plugin requires the admin role')
      const admin = await reviewerRow(caller)

      await repository.transaction(async (tx) => {
        const plugin = await tx.getPluginByName(name)
        if (plugin === null) throw notFound('no such plugin')
        if (plugin.status === 'WITHDRAWN') throw conflict('this plugin is already withdrawn')
        await tx.updatePlugin(plugin.id, { status: 'WITHDRAWN' })
        await tx.createAudit({
          actorId: admin.id,
          action: 'plugin.withdrawn',
          targetType: 'plugin',
          targetId: plugin.id,
          metadata: { name: plugin.name, ...(input.reason === undefined ? {} : { reason: input.reason }) },
        })
      })

      return { name, status: 'withdrawn' }
    },

    async withdrawVersion(name, version, input, actor) {
      const caller = requireActor(actor)
      if (!isAdmin(caller)) throw forbidden('withdrawing a version requires the admin role')
      const admin = await reviewerRow(caller)

      await repository.transaction(async (tx) => {
        const plugin = await tx.getPluginByName(name)
        if (plugin === null) throw notFound('no such plugin')
        const row = await tx.getVersion(plugin.id, version)
        if (row === null) throw notFound('no such version')
        if (row.status === 'WITHDRAWN') throw conflict('this version is already withdrawn')
        // The only permitted transition on a published version is withdrawal.
        await tx.updateVersion(row.id, { status: 'WITHDRAWN' })
        await tx.createAudit({
          actorId: admin.id,
          action: 'version.withdrawn',
          targetType: 'version',
          targetId: row.id,
          metadata: { name: plugin.name, version, ...(input.reason === undefined ? {} : { reason: input.reason }) },
        })
      })

      return { name, version, status: 'withdrawn' }
    },
  }
}
