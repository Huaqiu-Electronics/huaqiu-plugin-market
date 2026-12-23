/**
 * `GET /api/v1/me/artifacts` — artifacts owned by the caller.
 */
import { getServices } from '@/lib/container'
import { handle, json } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    return json(await services.artifacts.getMyArtifacts(actor))
  })
}
