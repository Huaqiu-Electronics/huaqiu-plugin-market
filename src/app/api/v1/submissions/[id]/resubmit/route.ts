/**
 * `POST /api/v1/submissions/{id}/resubmit` — replace the artifact of a rejected
 * submission. The submission id, identity and version stay; the bytes are
 * re-verified and the review history is preserved.
 */
import { resubmitSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readJson } from '@/lib/http'
import { actorOf, spendSubmissionToken } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    spendSubmissionToken(actor, request, services)
    const { id } = await context.params
    const input = await readJson(request, resubmitSchema)
    return json(await services.artifacts.resubmitRejectedSubmission(decodeURIComponent(id), input, actor))
  })
}
