/**
 * `GET /api/v1/me/submissions` — the caller's own submission history.
 */
import { submissionListQuerySchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readQuery } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    const query = readQuery(request, submissionListQuerySchema)
    return json(await services.artifacts.getMySubmissions(query, actor))
  })
}
