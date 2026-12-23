/**
 * `GET /admin/submissions/<id>/artifact` — download the bytes a submission was
 * reviewed from, through the same download service as the public admin API:
 * reviewer role required, digest rechecked before serving.
 */
import { getServices } from '@/lib/container'
import { unauthorized } from '@/lib/errors'
import { handle } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    if (actor === null) throw unauthorized()
    const { id } = await context.params
    const download = await services.download.submissionArtifact(id, actor)

    return new Response(new Uint8Array(download.bytes), {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-length': String(download.bytes.length),
        'content-disposition': `attachment; filename="${download.fileName}"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-artifact-sha512': download.sha512,
      },
    })
  })
}
