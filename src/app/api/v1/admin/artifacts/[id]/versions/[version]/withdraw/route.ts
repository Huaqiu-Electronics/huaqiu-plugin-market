/**
 * `POST /api/v1/admin/artifacts/{id}/versions/{version}/withdraw` — withdraw a
 * published version (admin only, non-destructive).
 */
import { withdrawSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readJson } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; version: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    const { id, version } = await context.params
    const input = await readJson(request, withdrawSchema)
    return json(
      await services.review.withdrawArtifactVersion(decodeURIComponent(id), decodeURIComponent(version), input, actor),
    )
  })
}
