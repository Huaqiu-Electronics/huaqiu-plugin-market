/**
 * `POST /api/v1/submissions/:id/resubmit` — replace the artifact of a rejected
 * submission. The version identity stays; the bytes and digest are re-proved.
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
    return json(await services.submissions.resubmit(id, input, actor))
  })
}
