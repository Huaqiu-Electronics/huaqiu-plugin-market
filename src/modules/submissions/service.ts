/**
 * Submission service: accept an artifact reference, prove it, record it.
 *
 * The sequence is fixed and each step exists for a reason (spec §5):
 *
 *   1. ownership  — a contributor may not publish under someone else's name;
 *   2. state      — a published version is immutable, a pending one is not
 *                   submitted twice;
 *   3. verification — the server fetches the artifact, re-hashes it, inspects
 *                   the archive and re-reads the manifest from the bytes;
 *   4. persistence — only now are rows written, in one transaction.
 *
 * Because verification happens before any write, a rejected artifact leaves no
 * row behind for an administrator to clean up.
 */
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import type {
  CreateSubmissionInput,
  ResubmitInput,
  ReviewView,
  SubmissionListQuery,
  SubmissionListResult,
  SubmissionView,
} from '@/contracts'
import { conflict, forbidden, notFound } from '@/lib/errors'
import { isAdmin, isReviewer, requireActor, type Actor } from '../identity/service'
import { verifyArtifact, type ArtifactLimits, type ArtifactSource } from '../distribution/artifact'
import type { SubmissionBundle, SubmissionMetadata } from '../types'
import { persistedSubmissionStatus, wireSubmissionStatus } from '../status-map'

export interface SubmissionServiceOptions {
  readonly repository: MarketplaceRepository
  readonly source: ArtifactSource
  readonly limits: ArtifactLimits
}

export interface SubmissionService {
  create(input: CreateSubmissionInput, actor: Actor | null): Promise<SubmissionView>
  get(id: string, actor: Actor | null): Promise<SubmissionView>
  resubmit(id: string, input: ResubmitInput, actor: Actor | null): Promise<SubmissionView>
  list(query: SubmissionListQuery, actor: Actor | null): Promise<SubmissionListResult>
}

const DECISION: Record<string, ReviewView['decision']> = {
  APPROVE: 'approve',
  REJECT: 'reject',
  WITHDRAW: 'withdraw',
  REQUEST_CHANGES: 'request_changes',
}


/** Map a persisted bundle onto the wire view. */
export function toSubmissionView(bundle: SubmissionBundle): SubmissionView {
  const rejected = bundle.submission.status === 'REJECTED'
  const rejection = rejected
    ? [...bundle.reviews].reverse().find((review) => review.decision === 'REJECT')
    : undefined
  return {
    id: bundle.submission.id,
    status: wireSubmissionStatus(bundle.submission.status),
    pluginName: bundle.plugin?.name ?? null,
    version: bundle.version.version,
    submitter: bundle.submitterName,
    artifact: {
      url: bundle.submission.artifactUrl,
      sha512: bundle.submission.artifactSha,
      size: bundle.submission.metadata.artifactSize ?? bundle.version.artifactSize,
    },
    releaseNotes: bundle.submission.metadata.releaseNotes ?? null,
    submittedAt: bundle.submission.createdAt.toISOString(),
    updatedAt: bundle.submission.updatedAt.toISOString(),
    publishedAt: bundle.version.publishedAt?.toISOString() ?? null,
    rejectionReason: rejection?.comment ?? null,
    reviews: bundle.reviews.map((review) => ({
      decision: DECISION[review.decision] ?? 'request_changes',
      comment: review.comment,
      reviewer: review.reviewerName ?? null,
      createdAt: review.createdAt.toISOString(),
    })),
  }
}

export function createSubmissionService(options: SubmissionServiceOptions): SubmissionService {
  const { repository, source, limits } = options

  const loadBundle = async (id: string): Promise<SubmissionBundle> => {
    const bundle = await repository.getSubmissionBundle(id)
    if (bundle === null) throw notFound('no such submission')
    return bundle
  }

  /** The persisted user behind the request, with its internal id. */
  const actorRow = async (actor: Actor) =>
    repository.upsertUser({ externalId: actor.externalId, displayName: actor.displayName })

  return {
    async create(input: CreateSubmissionInput, actor: Actor | null): Promise<SubmissionView> {
      const caller = requireActor(actor)
      const user = await actorRow(caller)

      const existingPlugin = await repository.getPluginByName(input.name)
      if (existingPlugin !== null && existingPlugin.authorId !== user.id && !isAdmin(caller)) {
        // Package-name ownership is a server decision (spec §4): claiming another
        // publisher's name is refused before the artifact is even fetched.
        throw forbidden('this package name belongs to another publisher')
      }

      const existingVersion = existingPlugin === null
        ? null
        : await repository.getVersion(existingPlugin.id, input.version)
      if (existingVersion !== null) {
        if (existingVersion.status === 'APPROVED') {
          throw conflict('version already published; publish a new version instead', {
            version: input.version,
          })
        }
        if (existingVersion.status === 'PENDING') {
          throw conflict('this version is already awaiting review', { version: input.version })
        }
      }

      const verified = await verifyArtifact({
        url: input.artifactUrl,
        expectedSha512: input.sha512,
        expectedSize: input.artifactSize,
        claim: {
          name: input.name,
          version: input.version,
          compatibilityDsh: input.compatibility.dsh,
        },
        source,
        limits,
      })

      // The manifest and the submission must agree; when the client omits the
      // requirement, the artifact's own `engines.dsh` becomes the record. A client
      // therefore cannot install a version whose compatibility nobody declared.
      const compatibility: SubmissionMetadata['compatibility'] = {
        ...input.compatibility,
        ...(input.compatibility.dsh === undefined && verified.manifest.enginesDsh !== undefined
          ? { dsh: verified.manifest.enginesDsh }
          : {}),
      }

      const metadata: SubmissionMetadata = {
        displayName: input.displayName,
        description: input.description,
        category: input.category,
        ...(input.iconUrl === undefined ? {} : { iconUrl: input.iconUrl }),
        ...(input.repositoryUrl === undefined ? {} : { repositoryUrl: input.repositoryUrl }),
        ...(input.releaseNotes === undefined ? {} : { releaseNotes: input.releaseNotes }),
        compatibility,
        ...(input.source === undefined ? {} : { source: input.source }),
        artifactSize: verified.size,
      }

      const submissionId = await repository.transaction(async (tx) => {
        const plugin = existingPlugin ?? await tx.createPlugin({
          name: input.name,
          displayName: input.displayName,
          description: input.description,
          category: input.category,
          iconUrl: input.iconUrl ?? null,
          authorId: user.id,
          repositoryUrl: input.repositoryUrl ?? null,
        })

        const version = existingVersion === null
          ? await tx.createVersion({
            pluginId: plugin.id,
            version: input.version,
            description: input.releaseNotes ?? null,
            artifactUrl: input.artifactUrl,
            sha512: verified.sha512,
            artifactSize: verified.size,
            manifest: verified.manifest.raw,
            compatibility,
            status: 'PENDING',
          })
          : await tx.updateVersion(existingVersion.id, {
            status: 'PENDING',
            publishedAt: null,
            description: input.releaseNotes ?? null,
            artifactUrl: input.artifactUrl,
            sha512: verified.sha512,
            artifactSize: verified.size,
          })

        const submission = await tx.createSubmission({
          pluginId: plugin.id,
          versionId: version.id,
          submitterId: user.id,
          artifactUrl: input.artifactUrl,
          artifactSha: verified.sha512,
          metadata,
        })
        await tx.createAudit({
          actorId: user.id,
          action: 'submission.created',
          targetType: 'submission',
          targetId: submission.id,
          metadata: { name: plugin.name, version: version.version },
        })
        return submission.id
      })

      return toSubmissionView(await loadBundle(submissionId))
    },

    async get(id: string, actor: Actor | null): Promise<SubmissionView> {
      const bundle = await loadBundle(id)
      const caller = requireActor(actor)
      const user = await actorRow(caller)
      if (!isReviewer(caller) && bundle.submission.submitterId !== user.id) {
        // Answer as if it does not exist: a contributor enumerating ids must not
        // learn which private submissions are real (spec §9).
        throw notFound('no such submission')
      }
      return toSubmissionView(bundle)
    },

    async resubmit(id: string, input: ResubmitInput, actor: Actor | null): Promise<SubmissionView> {
      const bundle = await loadBundle(id)
      const caller = requireActor(actor)
      const user = await actorRow(caller)
      if (bundle.submission.submitterId !== user.id && !isAdmin(caller)) {
        throw forbidden('only the submitter may resubmit this artifact')
      }
      if (bundle.submission.status !== 'REJECTED') {
        throw conflict('only a rejected submission may be resubmitted', {
          status: bundle.submission.status.toLowerCase(),
        })
      }
      if (bundle.version.status === 'APPROVED') {
        throw conflict('a published version is immutable')
      }
      const name = bundle.plugin?.name
      if (name === undefined) throw notFound('the submitted plugin identity is unavailable')

      const verified = await verifyArtifact({
        url: input.artifactUrl,
        expectedSha512: input.sha512,
        expectedSize: input.artifactSize,
        claim: { name, version: bundle.version.version, compatibilityDsh: bundle.version.compatibility.dsh },
        source,
        limits,
      })

      await repository.transaction(async (tx) => {
        await tx.updateVersion(bundle.version.id, {
          status: 'PENDING',
          publishedAt: null,
          artifactUrl: input.artifactUrl,
          sha512: verified.sha512,
          artifactSize: verified.size,
          ...(input.releaseNotes === undefined ? {} : { description: input.releaseNotes }),
        })
        await tx.replaceSubmissionArtifact(id, {
          artifactUrl: input.artifactUrl,
          artifactSha: verified.sha512,
          artifactSize: verified.size,
        })
        await tx.updateSubmission(id, { status: 'SUBMITTED' })
        await tx.createAudit({
          actorId: user.id,
          action: 'submission.resubmitted',
          targetType: 'submission',
          targetId: id,
          metadata: { name, version: bundle.version.version },
        })
      })

      return toSubmissionView(await loadBundle(id))
    },

    async list(query: SubmissionListQuery, actor: Actor | null): Promise<SubmissionListResult> {
      const caller = requireActor(actor)
      const user = await actorRow(caller)
      const page = await repository.listSubmissions({
        ...(query.status === undefined ? {} : { status: persistedSubmissionStatus(query.status) }),
        ...(query.q === undefined ? {} : { q: query.q }),
        ...(isReviewer(caller) ? {} : { submitterId: user.id }),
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
  }
}
