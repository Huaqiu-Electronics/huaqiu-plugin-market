/**
 * `POST /api/v1/admin/artifacts/{id}/withdraw` — remove an artifact from the
 * catalog without deleting its rows (admin only).
 */
import { withdrawSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readJson } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    const { id } = await context.params
    const input = await readJson(request, withdrawSchema)
    return json(await services.review.withdrawArtifact(decodeURIComponent(id), input, actor))
  })
}
