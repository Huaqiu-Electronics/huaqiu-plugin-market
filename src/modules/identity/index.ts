/**
 * Identity wiring: pick the provider a deployment can actually authenticate
 * with, then resolve the persisted user row and its effective roles.
 */
import { getConfig, type Config } from '@/lib/config'
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import { logger } from '@/lib/logger'
import { createDevIdentityProvider } from './providers/dev'
import { createHuaqiuIdentityProvider } from './providers/huaqiu'
import {
  resolveRoles,
  type Actor,
  type IdentityProvider,
} from './service'

export * from './service'

/**
 * Build the providers this process can authenticate with, strongest first.
 *
 * A deployment configured with the Huaqiu endpoint never falls back to the dev
 * header: a stale header must not shadow a real identity.
 */
export function createIdentityProvider(config: Config = getConfig()): IdentityProvider {
  if (config.huaqiuIdentity !== undefined) {
    return createHuaqiuIdentityProvider(config.huaqiuIdentity)
  }
  if (config.allowDevIdentity) {
    logger.warn('dev identity provider enabled: requests are authenticated by a header')
    return createDevIdentityProvider()
  }
  return {
    name: 'none',
    enabled: false,
    async resolve(): Promise<Actor | null> {
      return null
    },
  }
}

/**
 * Resolve the caller into an actor with its persisted identity.
 *
 * Roles are recomputed on every request from the user row plus the bootstrap
 * configuration, so a revoked admin loses the capability immediately.
 */
export async function resolveActor(
  request: Request,
  repository: MarketplaceRepository,
  provider: IdentityProvider,
  config: Config,
): Promise<Actor | null> {
  const resolved = await provider.resolve(request)
  if (resolved === null) return null

  const user = await repository.upsertUser({
    externalId: resolved.externalId,
    displayName: resolved.displayName,
  })
  const roles = resolveRoles(user.externalId, user.roles, {
    adminUserIds: config.adminUserIds,
    reviewerUserIds: config.reviewerUserIds,
  })
  return { externalId: user.externalId, displayName: user.displayName, roles }
}
