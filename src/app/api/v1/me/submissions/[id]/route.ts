/**
 * `GET /api/v1/me/submissions/{id}` — submission detail + reviews. Own
 * submissions for contributors; any submission for reviewer/admin.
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
    return json(await services.artifacts.getMySubmission(decodeURIComponent(id), actor))
  })
}
