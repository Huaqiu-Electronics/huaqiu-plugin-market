/**
 * `POST /api/v1/uploads` — multipart upload (field `file`) of an artifact ZIP.
 * `GET /api/v1/uploads` — the caller's upload history.
 */
import { paginationSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readQuery } from '@/lib/http'
import { actorOf, spendSubmissionToken } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    spendSubmissionToken(actor, request, services)
    return json(await services.uploads.create(request, actor), 201)
  })
}

export async function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    const query = readQuery(request, paginationSchema)
    return json(await services.uploads.list(query, actor))
  })
}
