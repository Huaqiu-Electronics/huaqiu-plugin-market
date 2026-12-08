/**
 * `POST /api/v1/admin/plugins/:name/versions/:version/withdraw` — withdraw one
 * published version while leaving the plugin's other versions discoverable.
 */
import { packageNameSchema, semverSchema, withdrawSchema } from '@/contracts'
import { invalidInput } from '@/lib/errors'
import { getServices } from '@/lib/container'
import { handle, json, readJson } from '@/lib/http'
import { actorOf } from '@/lib/request-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ name: string; version: string }> },
): Promise<Response> {
  return handle(async () => {
    const services = getServices()
    const actor = await actorOf(request, services)
    const { name, version } = await context.params
    const parsedName = packageNameSchema.safeParse(decodeURIComponent(name))
    if (!parsedName.success) throw invalidInput('the plugin name is not a valid package name')
    const parsedVersion = semverSchema.safeParse(decodeURIComponent(version))
    if (!parsedVersion.success) throw invalidInput('the version is not a valid SemVer version')
    const input = await readJson(request, withdrawSchema)
    return json(await services.review.withdrawVersion(parsedName.data, parsedVersion.data, input, actor))
  })
}
