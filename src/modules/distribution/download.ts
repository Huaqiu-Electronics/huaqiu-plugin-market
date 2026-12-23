/**
 * Administrator artifact download (PRD §9.5).
 *
 * A reviewer has to be able to open the archive — approving something you cannot
 * inspect is not a review. Three rules keep that safe:
 *
 * 1. **The same authorisation as the rest of the review surface.** Reviewer role
 *    plus the submission lookup, so a contributor cannot download anything.
 * 2. **The configured storage adapter.** Bytes are read through the adapter that
 *    stored them, never by following the URL the submission carries.
 * 3. **The digest is rechecked.** If the object behind the URL no longer hashes
 *    to the SHA-512 recorded at submission time, the download is refused rather
 *    than handing a reviewer different bytes than the queue describes.
 */
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import type { UploadStorage } from '@/infrastructure/storage'
import { AppError, conflict, notFound } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { downloadName } from '@/lib/download-name'
import { requireRole, type Actor } from '../identity/service'
import { digestsMatch, sha512Of } from './validate'

export interface SubmissionArtifactDownload {
  readonly bytes: Buffer
  readonly fileName: string
  readonly sha512: string
  readonly submissionId: string
}

export interface DownloadService {
  submissionArtifact(id: string, actor: Actor | null): Promise<SubmissionArtifactDownload>
}

export interface DownloadServiceOptions {
  readonly repository: MarketplaceRepository
  readonly storage: UploadStorage
}

export function createDownloadService(options: DownloadServiceOptions): DownloadService {
  const { repository, storage } = options

  return {
    async submissionArtifact(id, actor): Promise<SubmissionArtifactDownload> {
      requireRole(actor, 'reviewer')
      const bundle = await repository.getSubmissionBundle(id)
      if (bundle === null) throw notFound('no such submission')
      const { version, artifact } = bundle

      let bytes: Buffer
      try {
        bytes = await storage.read(version.artifactUrl)
      } catch (error) {
        logger.warn('artifact download failed', {
          submission: id,
          error: error instanceof Error ? error.message : String(error),
        })
        throw new AppError('internal', 'the artifact could not be read from storage; it may have expired', {
          status: 502,
        })
      }

      if (!digestsMatch(sha512Of(bytes), version.sha512)) {
        logger.warn('stored artifact no longer matches the recorded digest', { submission: id })
        throw conflict('the stored artifact no longer matches the digest recorded at submission')
      }

      return {
        bytes,
        fileName: downloadName(artifact.name, version.version),
        sha512: version.sha512,
        submissionId: id,
      }
    },
  }
}
