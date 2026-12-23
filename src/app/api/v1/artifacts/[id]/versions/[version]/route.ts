/**
 * `GET /api/v1/artifacts/{id}/versions/{version}` — installation metadata for
 * one approved version. This is the only response a client may install from.
 */
import { getServices } from '@/lib/container'
import { handle, json } from '@/lib/http'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; version: string }> },
): Promise<Response> {
  return handle(async () => {
    const { id, version } = await context.params
    return json(
      await getServices().catalog.getInstallationMetadata(decodeURIComponent(id), decodeURIComponent(version)),
    )
  })
}
