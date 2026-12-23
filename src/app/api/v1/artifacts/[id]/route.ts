/**
 * `GET /api/v1/artifacts/{id}` — artifact detail + published versions.
 * `PATCH /api/v1/artifacts/{id}` — owner edits descriptive metadata only.
 */
import { patchArtifactSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readJson } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const { id } = await context.params
    return json(await getServices().catalog.getArtifact(decodeURIComponent(id)))
  })
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    const { id } = await context.params
    const input = await readJson(request, patchArtifactSchema)
    return json(await services.artifacts.updateArtifactMetadata(decodeURIComponent(id), input, actor))
  })
}
