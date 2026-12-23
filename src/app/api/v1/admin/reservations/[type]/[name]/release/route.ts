/**
 * `POST /api/v1/admin/reservations/{type}/{name}/release` — release an
 * abandoned initial name reservation (admin only, never published).
 */
import { artifactTypeSchema, packageNameSchema, skillNameSchema } from '@/contracts'
import { invalidInput } from '@/lib/errors'
import { getServices } from '@/lib/container'
import { handle, json } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ type: string; name: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    const params = await context.params
    const type = artifactTypeSchema.safeParse(decodeURIComponent(params.type))
    if (!type.success) throw invalidInput('the artifact type must be "plugin" or "skill"')
    const rawName = decodeURIComponent(params.name)
    const nameSchema = type.data === 'skill' ? skillNameSchema : packageNameSchema
    const name = nameSchema.safeParse(rawName)
    if (!name.success) throw invalidInput('the artifact name is not valid for its type')
    return json(await services.review.releaseReservation(type.data, name.data, actor))
  })
}
