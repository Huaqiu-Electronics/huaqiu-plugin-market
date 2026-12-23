/**
 * `POST /api/v1/artifacts/check-updates` — newer approved versions for a list of
 * installed artifacts (PRD §8.8). Never downloads or hashes packages.
 */
import { checkUpdatesSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { handle, json, readJson } from '@/lib/http'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handle(async () => {
    const input = await readJson(request, checkUpdatesSchema)
    return json(await getServices().updates.checkArtifactUpdates(input))
  })
}
