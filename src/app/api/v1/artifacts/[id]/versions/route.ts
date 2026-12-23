/**
 * `GET /api/v1/artifacts/{id}/versions` — approved versions, newest first.
 * `POST /api/v1/artifacts/{id}/versions` — owner submits a new version.
 */
import { createVersionSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readJson } from '@/lib/http'
import { actorOf, spendSubmissionToken } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const { id } = await context.params
    return json(await getServices().catalog.listArtifactVersions(decodeURIComponent(id)))
  })
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    spendSubmissionToken(actor, request, services)
    const { id } = await context.params
    const input = await readJson(request, createVersionSchema)
    return json(await services.artifacts.submitArtifactVersion(decodeURIComponent(id), input, actor), 201)
  })
}
