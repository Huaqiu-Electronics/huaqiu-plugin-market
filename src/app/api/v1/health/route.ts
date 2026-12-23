/**
 * `GET /api/v1/health` — liveness/readiness. Reports database reachability and
 * returns 503 when the configured store is unreachable.
 */
import { getConfig } from '@/lib/config'
import { getServices } from '@/lib/container'
import { handle, json } from '@/lib/http'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return handle(async () => {
    const config = getConfig()
    const services = getServices()
    let database: 'ok' | 'unconfigured' | 'unreachable' = 'unconfigured'
    if (config.databaseUrl !== undefined) {
      try {
        await services.repository.ping()
        database = 'ok'
      } catch (error) {
        database = 'unreachable'
        logger.error('health check: database unreachable', {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    } else {
      try {
        await services.repository.ping()
        database = 'ok'
      } catch {
        database = 'unreachable'
      }
    }
    const healthy = database !== 'unreachable'
    return json(
      {
        status: healthy ? 'ok' : 'degraded',
        version: process.env.npm_package_version ?? '0.1.0',
        database,
        storage: services.storage.kind,
        identity: services.identity.name,
      },
      healthy ? 200 : 503,
    )
  })
}
