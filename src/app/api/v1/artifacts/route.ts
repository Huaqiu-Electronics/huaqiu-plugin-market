/**
 * `GET /api/v1/artifacts` — public catalog listing.
 * `POST /api/v1/artifacts` — verify an uploaded artifact and record a new
 * submission (initial identity or, for the owner, a new version).
 */
import { artifactListQuerySchema, createArtifactSubmissionSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readJson, readQuery } from '@/lib/http'
import { actorOf, spendSubmissionToken } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const query = readQuery(request, artifactListQuerySchema)
    return json(await getServices().catalog.listArtifacts(query))
  })
}

export async function POST(request: Request): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    spendSubmissionToken(actor, request, services)
    const input = await readJson(request, createArtifactSubmissionSchema)
    return json(await services.artifacts.createArtifactSubmission(input, actor), 201)
  })
}
