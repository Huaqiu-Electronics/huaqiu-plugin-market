/**
 * `GET /admin/submissions/<id>/artifact` — download the bytes a submission was
 * reviewed from.
 *
 * A reviewer has to be able to open the archive — approving something you cannot
 * inspect is not a review. Three rules keep that safe:
 *
 * 1. **The same authorisation as the rest of the review surface.** `actorOf` plus
 *    `submissions.get`, so a contributor reaches only their own artifact and a
 *    stranger gets the same 404 as for an id that never existed (spec §9).
 * 2. **The configured artifact source.** Bytes are read through the adapter that
 *    verified them, never by following the URL the submission carries, so the
 *    host allow-list, size ceiling and timeout all still apply.
 * 3. **The digest is rechecked.** If the object behind the URL no longer hashes
 *    to the SHA-512 recorded at submission time, the download is refused rather
 *    than handing a reviewer different bytes than the queue describes.
 */
import { getServices } from '@/lib/container'
import { downloadName } from '@/lib/download-name'
import { unauthorized } from '@/lib/errors'
import { handle } from '@/lib/http'
import { logger } from '@/lib/logger'
import { actorOf } from '@/lib/request-auth'
import { digestsMatch, sha512Of } from '@/modules/distribution/artifact'

export const dynamic = 'force-dynamic'

function text(message: string, status: number): Response {
  return new Response(`${message}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    // Checked before the submission is looked up, so an anonymous caller gets the
    // same 401 whether or not the id exists.
    if (actor === null) throw unauthorized()
    const { id } = await context.params

    const submission = await services.submissions.get(id, actor)
    const { url, sha512 } = submission.artifact

    let bytes: Buffer
    try {
      bytes = (await services.artifactSource.fetch(url)).bytes
    } catch (error) {
      logger.warn('artifact download failed', {
        submission: id,
        url,
        error: error instanceof Error ? error.message : String(error),
      })
      return text('the artifact could not be read from storage; it may have expired', 502)
    }

    if (!digestsMatch(sha512Of(bytes), sha512)) {
      logger.warn('stored artifact no longer matches the recorded digest', { submission: id, url })
      return text('the stored artifact no longer matches the digest recorded at submission', 409)
    }

    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-length': String(bytes.length),
        'content-disposition': `attachment; filename="${downloadName(submission.pluginName, submission.version)}"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        // The digest is the identity of these bytes; make it checkable offline.
        'x-artifact-sha512': sha512,
      },
    })
  })
}
