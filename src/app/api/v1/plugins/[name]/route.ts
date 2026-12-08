/**
 * `GET /api/v1/plugins/:name` — plugin metadata plus approved versions.
 */
import { packageNameSchema } from '@/contracts'
import { invalidInput } from '@/lib/errors'
import { getServices } from '@/lib/container'
import { handle, json } from '@/lib/http'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: Request,
  context: { params: Promise<{ name: string }> },
): Promise<Response> {
  return handle(async () => {
    const { name } = await context.params
    const parsed = packageNameSchema.safeParse(decodeURIComponent(name))
    if (!parsed.success) throw invalidInput('the plugin name is not a valid package name')
    return json(await getServices().catalog.getPlugin(parsed.data))
  })
}
