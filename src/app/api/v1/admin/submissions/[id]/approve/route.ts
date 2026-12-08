/**
 * `POST /api/v1/admin/submissions/:id/approve` — publish the version.
 *
 * Publication is a transaction: version status, submission status, the review
 * row and the audit row commit together (spec §9).
 */
import { approveSchema } from '@/contracts'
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
    const input = await readJson(request, approveSchema)
    return json(await services.review.approve(id, input, actor))
  })
}
