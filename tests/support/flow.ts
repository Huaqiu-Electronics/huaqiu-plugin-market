/**
 * Workflow helpers: publish a plugin through the real services.
 *
 * Tests that care about the catalog should not re-implement submit+approve, so
 * this is the one path that does it.
 */
import type { Actor } from '@/modules/identity/service'
import type { Harness } from './harness'
import { pluginZip } from './zip'
import { submissionBody } from './harness'

export const contributor = (id = 'alice'): Actor => ({
  externalId: id,
  displayName: id[0]!.toUpperCase() + id.slice(1),
  roles: ['contributor'],
})

export const reviewer = (id = 'reviewer'): Actor => ({
  externalId: id,
  displayName: 'Reviewer',
  roles: ['contributor', 'reviewer'],
})

export const admin = (id = 'admin'): Actor => ({
  externalId: id,
  displayName: 'Admin',
  roles: ['contributor', 'reviewer', 'admin'],
})

export interface PublishOptions {
  readonly name: string
  readonly version: string
  readonly displayName?: string
  readonly category?: string
  readonly dsh?: string
  readonly minManagerVersion?: string
  readonly archive?: Buffer
  readonly url?: string
  readonly submitter?: Actor
}

/** Submit and approve one version; returns the submission id. */
export async function publish(harness: Harness, options: PublishOptions): Promise<string> {
  const url = options.url ?? `https://www.eda.cn/${options.name.replace(/[^a-z0-9]/gi, '-')}-${options.version}.zip`
  const bytes = options.archive
    ?? pluginZip({
      name: options.name,
      version: options.version,
      ...(options.dsh === undefined ? {} : { enginesDsh: options.dsh }),
    })
  const artifact = harness.serve(url, bytes)
  const submission = await harness.services.submissions.create(
    submissionBody({
      name: options.name,
      version: options.version,
      artifact,
      ...(options.displayName === undefined ? {} : { displayName: options.displayName }),
      ...(options.category === undefined ? {} : { category: options.category }),
      ...(options.dsh === undefined && options.minManagerVersion === undefined
        ? {}
        : {
          compatibility: {
            ...(options.dsh === undefined ? {} : { dsh: options.dsh }),
            ...(options.minManagerVersion === undefined ? {} : { minManagerVersion: options.minManagerVersion }),
          },
        }),
    }),
    options.submitter ?? contributor(),
  )
  await harness.services.review.approve(submission.id, {}, reviewer())
  return submission.id
}
