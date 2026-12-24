/**
 * Publishing service: uploads → verified artifacts → submissions and versions.
 *
 * The sequence is fixed and each step exists for a reason:
 *
 *   1. ownership  — a contributor may not publish under someone else's name;
 *   2. state      — a published version is immutable, a pending one is not
 *                   submitted twice, new versions outrank the latest published;
 *   3. verification — the server re-reads the uploaded bytes, checks the digest
 *                   and size recorded at upload time, inspects the archive and
 *                   re-reads `huaqiu-market.json` + manifest from the bytes;
 *   4. persistence — only then are rows written, in one transaction.
 *
 * Because verification completes before any write, a refused artifact leaves no
 * row behind for an administrator to clean up.
 */
import type {
  ArtifactDetail,
  CreateArtifactSubmissionInput,
  CreateVersionInput,
  OwnedArtifact,
  OwnedArtifactList,
  PatchArtifactInput,
  ResubmitInput,
  SubmissionListQuery,
  SubmissionListResult,
  SubmissionView,
} from '@/contracts'
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import type { UploadStorage } from '@/infrastructure/storage'
import { AppError, artifactMismatch, conflict, forbidden, invalidInput, notFound } from '@/lib/errors'
import { compareVersions } from '@/lib/semver'
import { logger } from '@/lib/logger'
import { isAdmin, isReviewer, requireActor, type Actor } from '../identity/service'
import type { CategoryService } from '../categories/service'
import { artifactDetailOf } from '../catalog/service'
import {
  digestsMatch,
  sha512Of,
  verifyArtifact,
  type ArchiveLimits,
  type VerifiedArtifact,
} from '../distribution/validate'
import type {
  ArtifactRecord,
  ArtifactVersionRecord,
  SubmissionBundle,
  SubmissionMetadata,
  SubmissionRecord,
  UserRecord,
} from '../types'
import { effectiveSubmissionStatus } from '../types'

export interface ArtifactService {
  createArtifactSubmission(input: CreateArtifactSubmissionInput, actor: Actor | null): Promise<SubmissionView>
  submitArtifactVersion(artifactId: string, input: CreateVersionInput, actor: Actor | null): Promise<SubmissionView>
  resubmitRejectedSubmission(id: string, input: ResubmitInput, actor: Actor | null): Promise<SubmissionView>
  updateArtifactMetadata(id: string, input: PatchArtifactInput, actor: Actor | null): Promise<ArtifactDetail>
  getMyArtifacts(actor: Actor | null): Promise<OwnedArtifactList>
  getMySubmissions(query: SubmissionListQuery, actor: Actor | null): Promise<SubmissionListResult>
  getMySubmission(id: string, actor: Actor | null): Promise<SubmissionView>
}

export interface ArtifactServiceOptions {
  readonly repository: MarketplaceRepository
  readonly storage: UploadStorage
  readonly limits: ArchiveLimits
  readonly categories: CategoryService
  /** How long an unpublished initial submission reserves its `(type, name)`. */
  readonly reservationTtlDays: number
  readonly now?: () => Date
}

/** Map a persisted submission bundle onto the wire view (PRD §8.6). */
export function toSubmissionView(bundle: SubmissionBundle): SubmissionView {
  const { submission, version, artifact, reviews } = bundle
  const status = effectiveSubmissionStatus(bundle)
  const metadata = submission.metadata
  const rejection =
    status === 'rejected' ? [...reviews].reverse().find((review) => review.decision === 'reject') : undefined
  return {
    id: submission.id,
    uploadId: submission.uploadId,
    status,
    type: artifact.type,
    name: artifact.name,
    version: version.version,
    displayName: metadata.displayName || artifact.displayName,
    shortDescription: metadata.shortDescription || artifact.shortDescription,
    longDescription: metadata.longDescription ?? null,
    categoryId: metadata.categoryId || artifact.categoryId,
    license: metadata.license || artifact.license,
    licenseName: metadata.licenseName ?? null,
    releaseNotes: version.releaseNotes ?? metadata.releaseNotes ?? null,
    artifact: { url: version.artifactUrl, sha512: version.sha512, size: version.packageSize },
    submittedAt: submission.createdAt.toISOString(),
    updatedAt: submission.updatedAt.toISOString(),
    publishedAt: version.publishedAt?.toISOString() ?? null,
    rejectionReason: rejection?.comment ?? null,
    reviews: reviews.map((review) => ({
      decision: review.decision,
      comment: review.comment,
      reviewer: review.reviewerName ?? null,
      createdAt: review.createdAt.toISOString(),
    })),
  }
}

/** Stable refusal for a version string that already has a row. */
function conflictForExistingVersion(row: ArtifactVersionRecord): AppError {
  switch (row.status) {
    case 'pending':
      return conflict('this version is already awaiting review', {
        reason: 'version_pending',
        version: row.version,
      })
    case 'approved':
      return conflict('this version is already published; publish a new version instead', {
        reason: 'version_published',
        version: row.version,
      })
    case 'withdrawn':
      return conflict(
        'this published version was withdrawn and cannot be submitted again; publish a new version instead',
        { reason: 'version_published', version: row.version },
      )
    case 'rejected':
    default:
      return conflict('this version has a rejected submission; resubmit that submission instead', {
        reason: 'version_pending',
        version: row.version,
      })
  }
}

function compatibilityFor(
  input: SubmissionMetadata['compatibility'],
  verified: VerifiedArtifact,
): NonNullable<SubmissionMetadata['compatibility']> {
  const dsh = input?.dsh ?? verified.compatibility.dsh
  const minManagerVersion = input?.minManagerVersion
  return {
    ...(dsh === undefined ? {} : { dsh }),
    ...(minManagerVersion === undefined ? {} : { minManagerVersion }),
  }
}

export function createArtifactService(options: ArtifactServiceOptions): ArtifactService {
  const { repository, storage, limits, categories } = options
  const clock = options.now ?? (() => new Date())
  const reservationTtlMs = Math.max(0, options.reservationTtlDays) * 24 * 60 * 60 * 1000

  const userOf = async (actor: Actor): Promise<UserRecord> =>
    repository.upsertUser({ externalId: actor.externalId, displayName: actor.displayName })

  const loadBundle = async (id: string): Promise<SubmissionBundle> => {
    const bundle = await repository.getSubmissionBundle(id)
    if (bundle === null) throw notFound('no such submission')
    return bundle
  }

  /** Re-read the stored upload bytes and prove they still match their record. */
  const loadUploadBytes = async (
    uploadId: string,
    user: UserRecord,
  ): Promise<{ upload: NonNullable<Awaited<ReturnType<MarketplaceRepository['getUpload']>>>; bytes: Buffer }> => {
    const upload = await repository.getUpload(uploadId)
    if (upload === null) throw notFound('no such upload')
    if (upload.ownerId !== user.id) throw forbidden('this upload belongs to another user')
    if (upload.submissionId !== null) {
      throw conflict('this upload has already been bound to a submission', { uploadId })
    }
    let bytes: Buffer
    try {
      bytes = await storage.read(upload.artifactUrl)
    } catch (error) {
      logger.error('stored upload could not be read', {
        upload: uploadId,
        error: error instanceof Error ? error.message : String(error),
      })
      throw new AppError('internal', 'the uploaded artifact could not be read; upload it again')
    }
    if (bytes.length !== upload.size || !digestsMatch(sha512Of(bytes), upload.sha512)) {
      throw artifactMismatch('the stored upload no longer matches its recorded integrity metadata', {
        uploadId,
      })
    }
    return { upload, bytes }
  }

  const assertLicense = (license: string, licenseName: string | null | undefined): void => {
    if (license === 'Other' && (licenseName ?? '').trim() === '') {
      throw invalidInput('licenseName is required when license is Other', { field: 'licenseName' })
    }
  }

  interface PersistInput {
    readonly artifact: ArtifactRecord
    readonly version: string
    readonly uploadId: string
    readonly artifactUrl: string
    readonly releaseNotes: string | null
    readonly manifest: Record<string, unknown>
    readonly sha512: string
    readonly size: number
    readonly compatibility: NonNullable<SubmissionMetadata['compatibility']>
    readonly source: SubmissionMetadata['source']
    readonly metadata: SubmissionMetadata
    readonly submitterId: string
    readonly now: Date
  }

  const persistVersionAndSubmission = async (
    tx: MarketplaceRepository,
    input: PersistInput,
  ): Promise<string> => {
    const version = await tx.createVersion({
      artifactId: input.artifact.id,
      version: input.version,
      releaseNotes: input.releaseNotes,
      uploadId: input.uploadId,
      artifactUrl: input.artifactUrl,
      packageSize: input.size,
      sha512: input.sha512,
      manifest: input.manifest,
      compatibility: input.compatibility,
      source: input.source ?? null,
      status: 'pending',
      submittedAt: input.now,
    })
    const submission = await tx.createSubmission({
      artifactId: input.artifact.id,
      versionId: version.id,
      submitterId: input.submitterId,
      uploadId: input.uploadId,
      status: 'submitted',
      metadata: input.metadata,
    })
    await tx.bindUpload(input.uploadId, submission.id)
    await tx.createAudit({
      actorId: input.submitterId,
      action: 'submission.created',
      targetType: 'submission',
      targetId: submission.id,
      metadata: {
        artifactId: input.artifact.id,
        type: input.artifact.type,
        name: input.artifact.name,
        version: input.version,
        uploadId: input.uploadId,
      },
    })
    return submission.id
  }

  return {
    async createArtifactSubmission(input: CreateArtifactSubmissionInput, actor: Actor | null): Promise<SubmissionView> {
      const caller = requireActor(actor)
      const user = await userOf(caller)
      assertLicense(input.license, input.licenseName)
      await categories.requireEnabled(input.categoryId)

      const { upload, bytes } = await loadUploadBytes(input.uploadId, user)
      const verified = verifyArtifact({
        bytes,
        limits,
        claim: {
          type: input.type,
          name: input.name,
          version: input.version,
          manifest: input.manifest,
        },
      })
      const now = clock()
      const compatibility = compatibilityFor(input.compatibility, verified)
      const metadata: SubmissionMetadata = {
        displayName: input.displayName,
        shortDescription: input.shortDescription,
        ...(input.longDescription === undefined ? {} : { longDescription: input.longDescription }),
        categoryId: input.categoryId,
        license: input.license,
        ...(input.licenseName === undefined ? {} : { licenseName: input.licenseName }),
        ...(input.iconUrl === undefined ? {} : { iconUrl: input.iconUrl }),
        ...(input.repositoryUrl === undefined ? {} : { repositoryUrl: input.repositoryUrl }),
        ...(input.releaseNotes === undefined ? {} : { releaseNotes: input.releaseNotes }),
        compatibility,
        ...(input.source === undefined ? {} : { source: input.source }),
        artifactSize: verified.size,
        fileName: upload.fileName,
      }

      const submissionId = await repository.transaction(async (tx) => {
        let artifact = await tx.getArtifactByTypeName(input.type, input.name)
        if (artifact !== null && artifact.ownerId !== user.id) {
          const versions = await tx.listVersions(artifact.id)
          const everPublished =
            artifact.status === 'withdrawn' ||
            artifact.latestPublishedVersion !== null ||
            versions.some(
              (row) => row.status === 'approved' || (row.status === 'withdrawn' && row.publishedAt !== null),
            )
          if (everPublished) throw forbidden('this artifact name belongs to another publisher')
          const age = now.getTime() - artifact.createdAt.getTime()
          if (age < reservationTtlMs) {
            throw conflict('this artifact name is reserved by another pending submission', {
              reason: 'artifact_name_reserved',
              type: input.type,
              name: input.name,
            })
          }
          // The reservation expired: release the abandoned draft and claim the name.
          await tx.deleteArtifact(artifact.id)
          artifact = null
        }

        if (artifact !== null) {
          // Owned by the caller: the same rules as submitting a new version.
          if (artifact.status === 'withdrawn') {
            throw conflict('this artifact is withdrawn', { reason: 'artifact_withdrawn' })
          }
          const existing = await tx.getVersion(artifact.id, input.version)
          if (existing !== null) throw conflictForExistingVersion(existing)
          const latest = artifact.latestPublishedVersion
          if (latest !== null) {
            const order = compareVersions(input.version, latest)
            if (order === null || order <= 0) {
              throw conflict('new versions must be greater than the latest published version', {
                reason: 'version_not_greater',
                version: input.version,
                latestVersion: latest,
              })
            }
          }
          return persistVersionAndSubmission(tx, {
            artifact,
            version: input.version,
            uploadId: upload.id,
            artifactUrl: upload.artifactUrl,
            releaseNotes: input.releaseNotes ?? null,
            manifest: verified.manifest,
            sha512: verified.sha512,
            size: verified.size,
            compatibility,
            source: input.source,
            metadata,
            submitterId: user.id,
            now,
          })
        }

        artifact = await tx.createArtifact({
          type: input.type,
          name: input.name,
          ownerId: user.id,
          displayName: input.displayName,
          shortDescription: input.shortDescription,
          longDescription: input.longDescription ?? null,
          categoryId: input.categoryId,
          license: input.license,
          licenseName: input.licenseName ?? null,
          iconUrl: input.iconUrl ?? null,
          repositoryUrl: input.repositoryUrl ?? null,
        })
        return persistVersionAndSubmission(tx, {
          artifact,
          version: input.version,
          uploadId: upload.id,
          artifactUrl: upload.artifactUrl,
          releaseNotes: input.releaseNotes ?? null,
          manifest: verified.manifest,
          sha512: verified.sha512,
          size: verified.size,
          compatibility,
          source: input.source,
          metadata,
          submitterId: user.id,
          now,
        })
      })

      return toSubmissionView(await loadBundle(submissionId))
    },

    async submitArtifactVersion(artifactId: string, input: CreateVersionInput, actor: Actor | null): Promise<SubmissionView> {
      const caller = requireActor(actor)
      const user = await userOf(caller)
      const artifact = await repository.getArtifactById(artifactId)
      if (artifact === null) throw notFound('no such artifact')
      if (artifact.ownerId !== user.id && !isAdmin(caller)) {
        throw forbidden('only the owner may submit a new version of this artifact')
      }
      if (artifact.status === 'withdrawn') {
        throw conflict('this artifact is withdrawn', { reason: 'artifact_withdrawn' })
      }

      const { upload, bytes } = await loadUploadBytes(input.uploadId, user)
      const verified = verifyArtifact({
        bytes,
        limits,
        claim: {
          type: artifact.type,
          name: artifact.name,
          version: input.version,
          manifest: input.manifest,
        },
      })
      const now = clock()
      const compatibility = compatibilityFor(input.compatibility, verified)
      const metadata: SubmissionMetadata = {
        displayName: artifact.displayName,
        shortDescription: artifact.shortDescription,
        ...(artifact.longDescription === null ? {} : { longDescription: artifact.longDescription }),
        categoryId: artifact.categoryId,
        license: artifact.license,
        ...(artifact.licenseName === null ? {} : { licenseName: artifact.licenseName }),
        ...(artifact.iconUrl === null ? {} : { iconUrl: artifact.iconUrl }),
        ...(artifact.repositoryUrl === null ? {} : { repositoryUrl: artifact.repositoryUrl }),
        ...(input.releaseNotes === undefined ? {} : { releaseNotes: input.releaseNotes }),
        compatibility,
        ...(input.source === undefined ? {} : { source: input.source }),
        artifactSize: verified.size,
        fileName: upload.fileName,
      }

      const submissionId = await repository.transaction(async (tx) => {
        const current = await tx.getArtifactById(artifactId)
        if (current === null) throw notFound('no such artifact')
        if (current.status === 'withdrawn') {
          throw conflict('this artifact is withdrawn', { reason: 'artifact_withdrawn' })
        }
        const existing = await tx.getVersion(current.id, input.version)
        if (existing !== null) throw conflictForExistingVersion(existing)
        const latest = current.latestPublishedVersion
        if (latest !== null) {
          const order = compareVersions(input.version, latest)
          if (order === null || order <= 0) {
            throw conflict('new versions must be greater than the latest published version', {
              reason: 'version_not_greater',
              version: input.version,
              latestVersion: latest,
            })
          }
        }
        return persistVersionAndSubmission(tx, {
          artifact: current,
          version: input.version,
          uploadId: upload.id,
          artifactUrl: upload.artifactUrl,
          releaseNotes: input.releaseNotes ?? null,
          manifest: verified.manifest,
          sha512: verified.sha512,
          size: verified.size,
          compatibility,
          source: input.source,
          metadata,
          submitterId: user.id,
          now,
        })
      })

      return toSubmissionView(await loadBundle(submissionId))
    },

    async resubmitRejectedSubmission(id: string, input: ResubmitInput, actor: Actor | null): Promise<SubmissionView> {
      const caller = requireActor(actor)
      const user = await userOf(caller)
      const bundle = await loadBundle(id)
      if (bundle.submission.submitterId !== user.id && !isAdmin(caller)) {
        throw forbidden('only the submitter may resubmit this artifact')
      }
      if (bundle.artifact.status === 'withdrawn') {
        throw conflict('this artifact is withdrawn', { reason: 'artifact_withdrawn' })
      }
      if (bundle.version.status === 'approved' || bundle.version.status === 'withdrawn') {
        throw conflict('a published version is immutable; publish a new version instead', {
          reason: 'version_published',
          version: bundle.version.version,
        })
      }
      if (bundle.submission.status !== 'rejected') {
        throw conflict(
          bundle.submission.status === 'withdrawn'
            ? 'a withdrawn submission cannot be resubmitted'
            : 'only a rejected submission may be resubmitted',
          {
            reason: 'submission_not_rejected',
            status: effectiveSubmissionStatus(bundle),
          },
        )
      }

      const { upload, bytes } = await loadUploadBytes(input.uploadId, user)
      const verified = verifyArtifact({
        bytes,
        limits,
        claim: {
          type: bundle.artifact.type,
          name: bundle.artifact.name,
          version: bundle.version.version,
        },
      })

      const now = clock()
      // Absent leaves the existing notes; an explicit empty string clears them.
      const releaseNotes =
        input.releaseNotes === undefined
          ? bundle.version.releaseNotes
          : input.releaseNotes.trim() === ''
            ? null
            : input.releaseNotes
      const { releaseNotes: staleReleaseNotes, ...restMetadata } = bundle.submission.metadata
      void staleReleaseNotes
      const metadata: SubmissionMetadata = {
        ...restMetadata,
        ...(releaseNotes === null ? {} : { releaseNotes }),
        artifactSize: verified.size,
        fileName: upload.fileName,
      }

      await repository.transaction(async (tx) => {
        const fresh = await tx.getSubmissionBundle(id)
        if (fresh === null) throw notFound('no such submission')
        if (fresh.artifact.status === 'withdrawn') {
          throw conflict('this artifact is withdrawn', { reason: 'artifact_withdrawn' })
        }
        if (fresh.version.status === 'approved' || fresh.version.status === 'withdrawn') {
          throw conflict('a published version is immutable; publish a new version instead', {
            reason: 'version_published',
            version: fresh.version.version,
          })
        }
        if (fresh.submission.status !== 'rejected') {
          throw conflict(
            fresh.submission.status === 'withdrawn'
              ? 'a withdrawn submission cannot be resubmitted'
              : 'only a rejected submission may be resubmitted',
            {
              reason: 'submission_not_rejected',
              status: effectiveSubmissionStatus(fresh),
            },
          )
        }
        await tx.updateVersion(fresh.version.id, {
          status: 'pending',
          publishedAt: null,
          releaseNotes,
          uploadId: upload.id,
          artifactUrl: upload.artifactUrl,
          packageSize: verified.size,
          sha512: verified.sha512,
          manifest: verified.manifest,
        })
        await tx.updateSubmission(id, {
          status: 'submitted',
          uploadId: upload.id,
          metadata,
          updatedAt: now,
        })
        await tx.bindUpload(upload.id, id)
        await tx.createAudit({
          actorId: user.id,
          action: 'submission.resubmitted',
          targetType: 'submission',
          targetId: id,
          metadata: {
            artifactId: fresh.artifact.id,
            type: fresh.artifact.type,
            name: fresh.artifact.name,
            version: fresh.version.version,
            uploadId: upload.id,
          },
        })
      })

      return toSubmissionView(await loadBundle(id))
    },

    async updateArtifactMetadata(id: string, input: PatchArtifactInput, actor: Actor | null): Promise<ArtifactDetail> {
      const caller = requireActor(actor)
      const user = await userOf(caller)
      const artifact = await repository.getArtifactById(id)
      if (artifact === null) throw notFound('no such artifact')
      if (artifact.ownerId !== user.id && !isAdmin(caller)) {
        throw forbidden('only the owner may edit this artifact')
      }
      if (artifact.status === 'withdrawn') {
        throw conflict('this artifact is withdrawn', { reason: 'artifact_withdrawn' })
      }
      if (input.categoryId !== undefined) await categories.requireEnabled(input.categoryId)

      const nextLicense = input.license ?? artifact.license
      let licenseNamePatch: string | null | undefined = input.licenseName
      if (nextLicense === 'Other') {
        const effective = input.licenseName === undefined ? artifact.licenseName : input.licenseName
        if (effective === null || effective.trim() === '') {
          throw invalidInput('licenseName is required when license is Other', { field: 'licenseName' })
        }
      } else if (input.license !== undefined && input.licenseName === undefined) {
        licenseNamePatch = null
      }

      const now = clock()
      const updated = await repository.updateArtifact(id, {
        ...(input.shortDescription === undefined ? {} : { shortDescription: input.shortDescription }),
        ...(input.longDescription === undefined ? {} : { longDescription: input.longDescription }),
        ...(input.categoryId === undefined ? {} : { categoryId: input.categoryId }),
        ...(input.license === undefined ? {} : { license: input.license }),
        ...(licenseNamePatch === undefined ? {} : { licenseName: licenseNamePatch }),
        ...(input.iconUrl === undefined ? {} : { iconUrl: input.iconUrl }),
        ...(input.repositoryUrl === undefined ? {} : { repositoryUrl: input.repositoryUrl }),
        updatedAt: now,
      })
      await repository.createAudit({
        actorId: user.id,
        action: 'artifact.metadata_updated',
        targetType: 'artifact',
        targetId: id,
        metadata: { fields: Object.keys(input).sort() },
      })
      const approved = await repository.listApprovedVersions(id)
      const publisher = await repository.getUserById(updated.ownerId)
      return artifactDetailOf(updated, approved, publisher?.displayName ?? 'unknown')
    },

    async getMyArtifacts(actor: Actor | null): Promise<OwnedArtifactList> {
      const caller = requireActor(actor)
      const user = await userOf(caller)
      const result = await repository.listArtifacts({ ownerId: user.id, sort: 'updated' })
      return {
        items: result.items.map(({ artifact }): OwnedArtifact => ({
          id: artifact.id,
          type: artifact.type,
          name: artifact.name,
          displayName: artifact.displayName,
          shortDescription: artifact.shortDescription,
          longDescription: artifact.longDescription,
          categoryId: artifact.categoryId as OwnedArtifact['categoryId'],
          license: artifact.license,
          licenseName: artifact.licenseName,
          repositoryUrl: artifact.repositoryUrl,
          status: artifact.status,
          latestVersion: (artifact.latestPublishedVersion ?? null) as OwnedArtifact['latestVersion'],
          createdAt: artifact.createdAt.toISOString(),
          updatedAt: artifact.updatedAt.toISOString(),
        })),
      }
    },

    async getMySubmissions(query: SubmissionListQuery, actor: Actor | null): Promise<SubmissionListResult> {
      const caller = requireActor(actor)
      const user = await userOf(caller)
      const result = await repository.listSubmissions({
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.type === undefined ? {} : { type: query.type }),
        ...(query.q === undefined || query.q.trim() === '' ? {} : { q: query.q.trim() }),
        submitterId: user.id,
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

    async getMySubmission(id: string, actor: Actor | null): Promise<SubmissionView> {
      const caller = requireActor(actor)
      const user = await userOf(caller)
      const bundle = await repository.getSubmissionBundle(id)
      if (bundle === null) throw notFound('no such submission')
      // Another contributor's submission is indistinguishable from a missing one.
      if (bundle.submission.submitterId !== user.id && !isReviewer(caller)) {
        throw notFound('no such submission')
      }
      return toSubmissionView(bundle)
    },
  }
}

/** Exposed for tests: the shape a submission row snapshot should retain. */
export type { SubmissionRecord }
