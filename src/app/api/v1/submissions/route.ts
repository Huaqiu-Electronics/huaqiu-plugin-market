/**
 * `POST /api/v1/submissions` — authenticate, then verify and record a submission.
 *
 * The artifact is uploaded by the DSH Host directly to Datastream; this endpoint
 * receives the resulting URL plus the identity/version claims and re-proves them
 * against the bytes (spec §5).
 */
import { createSubmissionSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readJson } from '@/lib/http'
import { actorOf, spendSubmissionToken } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    spendSubmissionToken(actor, request, services)
    const input = await readJson(request, createSubmissionSchema)
    return json(await services.submissions.create(input, actor), 201)
  })
}
