/**
 * Workflow helpers: publish a plugin or skill through the real services.
 *
 * Tests that care about the catalog should not re-implement upload+submit+approve,
 * so this is the one path that does it.
 */
import type { Actor } from '@/modules/identity/service'
import type { LicenseId } from '@/contracts'
import type { ArtifactType } from '@/modules/types'
import type { Harness } from './harness'
import { actorFor } from './harness'
import { pluginZip, skillZip } from './zip'

export const contributor = (id = 'alice'): Actor => actorFor(id)
export const reviewer = (id = 'reviewer'): Actor => actorFor(id, ['contributor', 'reviewer'])
export const admin = (id = 'admin'): Actor => actorFor(id, ['contributor', 'reviewer', 'admin'])

export interface PublishOptions {
  readonly type?: ArtifactType
  readonly name: string
  readonly version: string
  readonly displayName?: string
  readonly shortDescription?: string
  readonly longDescription?: string
  readonly categoryId?: string
  readonly license?: LicenseId
  readonly licenseName?: string
  readonly releaseNotes?: string
  readonly dsh?: string
  readonly minManagerVersion?: string
  readonly archive?: Buffer
  readonly fileName?: string
  readonly submitter?: Actor
  /** Skip approval: leaves the submission pending. */
  readonly approve?: boolean
  readonly approver?: Actor
}

export interface PublishedArtifact {
  readonly submissionId: string
  readonly uploadId: string
  readonly artifactId: string
  readonly bytes: Buffer
}

/** Submit (and by default approve) one new artifact version. */
export async function publish(harness: Harness, options: PublishOptions): Promise<PublishedArtifact> {
  const type = options.type ?? 'plugin'
  const submitter = options.submitter ?? contributor()
  const bytes =
    options.archive ??
    (type === 'plugin'
      ? pluginZip({
          name: options.name,
          version: options.version,
          ...(options.dsh === undefined ? {} : { enginesDsh: options.dsh }),
        })
      : skillZip({ name: options.name, version: options.version }))

  const upload = await harness.upload(bytes, {
    actor: submitter.externalId,
    fileName: options.fileName ?? `${options.name.replace(/[^a-z0-9.-]/gi, '-')}-${options.version}.zip`,
  })

  const compatibility = {
    ...(options.dsh === undefined ? {} : { dsh: options.dsh }),
    ...(options.minManagerVersion === undefined ? {} : { minManagerVersion: options.minManagerVersion }),
  }

  const submission = await harness.services.artifacts.createArtifactSubmission(
    {
      uploadId: upload.id,
      type,
      name: options.name,
      version: options.version,
      displayName: options.displayName ?? 'Fixture Artifact',
      shortDescription: options.shortDescription ?? 'A fixture artifact used by the marketplace tests.',
      ...(options.longDescription === undefined ? {} : { longDescription: options.longDescription }),
      categoryId: options.categoryId ?? (type === 'skill' ? 'design-review' : 'pcb-design'),
      license: options.license ?? 'MIT',
      ...(options.licenseName === undefined ? {} : { licenseName: options.licenseName }),
      ...(options.releaseNotes === undefined ? {} : { releaseNotes: options.releaseNotes }),
      compatibility,
    },
    submitter,
  )

  const artifact = await harness.repository.getArtifactByTypeName(type, options.name)
  if (artifact === null) throw new Error('publish: artifact was not created')

  if (options.approve !== false) {
    await harness.services.review.approve(submission.id, {}, options.approver ?? reviewer())
  }

  return { submissionId: submission.id, uploadId: upload.id, artifactId: artifact.id, bytes }
}
