/**
 * `GET /api/v1/admin/submissions/{id}` — submission detail + review history.
 */
import { getServices } from '@/lib/container'
import { handle, json } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    const { id } = await context.params
    return json(await services.review.getSubmission(decodeURIComponent(id), actor))
  })
}
