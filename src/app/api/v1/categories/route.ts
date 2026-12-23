/**
 * `GET /api/v1/categories` — enabled categories in display order.
 */
import { getServices } from '@/lib/container'
import { handle, json } from '@/lib/http'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return handle(async () => json(await getServices().categories.listCategories()))
}
