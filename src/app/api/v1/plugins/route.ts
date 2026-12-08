/**
 * `GET /api/v1/plugins` — approved catalog listing (spec §6).
 */
import { pluginListQuerySchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readQuery } from '@/lib/http'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const query = readQuery(request, pluginListQuerySchema)
    return json(await getServices().catalog.listPlugins(query))
  })
}
