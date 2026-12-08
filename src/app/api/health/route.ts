/**
 * `GET /api/health` — liveness/readiness for the container and the proxy.
 *
 * Reports the database when one is configured: a health check that answers 200
 * without touching PostgreSQL would let a broken deployment sit behind a healthy
 * load balancer.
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
        await services.repository.listUsers({ skip: 0, take: 1 })
        database = 'ok'
      } catch (error) {
        database = 'unreachable'
        logger.error('health check: database unreachable', {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const healthy = database !== 'unreachable'
    return json(
      {
        status: healthy ? 'ok' : 'degraded',
        version: process.env.npm_package_version ?? '0.1.0',
        database,
        identity: services.identity.name,
      },
      healthy ? 200 : 503,
    )
  })
}
