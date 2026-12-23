/**
 * `POST /api/v1/admin/submissions/{id}/reject` — require a reason (3–4,000
 * characters), record the rejection and keep the version unpublished.
 */
import { rejectSchema } from '@/contracts'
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
    const input = await readJson(request, rejectSchema)
    return json(await services.review.reject(decodeURIComponent(id), input, actor))
  })
}
