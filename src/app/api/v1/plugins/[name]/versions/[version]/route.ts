/**
 * `GET /api/v1/plugins/:name/versions/:version` — installation metadata.
 *
 * This is the only endpoint a DSH client installs from: it carries the immutable
 * artifact URL, its digest and the compatibility requirements (spec §6).
 */
import { packageNameSchema, semverSchema } from '@/contracts'
import { invalidInput } from '@/lib/errors'
import { getServices } from '@/lib/container'
import { handle, json } from '@/lib/http'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: Request,
  context: { params: Promise<{ name: string; version: string }> },
): Promise<Response> {
  return handle(async () => {
    const { name, version } = await context.params
    const parsedName = packageNameSchema.safeParse(decodeURIComponent(name))
    if (!parsedName.success) throw invalidInput('the plugin name is not a valid package name')
    const parsedVersion = semverSchema.safeParse(decodeURIComponent(version))
    if (!parsedVersion.success) throw invalidInput('the version is not a valid SemVer version')
    return json(await getServices().catalog.getInstallationMetadata(parsedName.data, parsedVersion.data))
  })
}
