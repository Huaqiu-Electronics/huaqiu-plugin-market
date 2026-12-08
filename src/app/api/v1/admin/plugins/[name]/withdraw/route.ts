/**
 * `POST /api/v1/admin/plugins/:name/withdraw` — remove a plugin from the catalog
 * without deleting its rows (spec §6).
 */
import { packageNameSchema, withdrawSchema } from '@/contracts'
import { invalidInput } from '@/lib/errors'
import { getServices } from '@/lib/container'
import { handle, json, readJson } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ name: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    const { name } = await context.params
    const parsed = packageNameSchema.safeParse(decodeURIComponent(name))
    if (!parsed.success) throw invalidInput('the plugin name is not a valid package name')
    const input = await readJson(request, withdrawSchema)
    return json(await services.review.withdrawPlugin(parsed.data, input, actor))
  })
}
