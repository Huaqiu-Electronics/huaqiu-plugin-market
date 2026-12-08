/**
 * Identity wiring: pick the provider a deployment can actually authenticate
 * with, then resolve the persisted user row and its effective roles.
 */
import { getConfig, type Config } from '@/lib/config'
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import { logger } from '@/lib/logger'
import { createDevIdentityProvider } from './providers/dev'
import { createHuaqiuIdentityProvider } from './providers/huaqiu'
import { createPasswordIdentityProvider } from './providers/password'
import { createValidateIdentityProvider } from './providers/validate'
import {
  resolveRoles,
  type Actor,
  type IdentityProvider,
} from './service'

export * from './service'

/**
 * Build the provider this process can authenticate with.
 *
 * The chain is evaluated in order, and the first provider that recognises the
 * request answers it:
 *
 * 1. `HUAQIU_IDENTITY_URL` — an endpoint that returns the user itself. Nothing
 *    is taken on trust, so when a deployment has one it answers alone; the
 *    boolean token check would add a second network call and no information.
 * 2. The platform's token check — the default. It answers "is this credential
 *    live", not "whose is it"; see `providers/validate.ts`. It returns `null`
 *    (not a refusal) when the request carries no token, so it costs nothing to
 *    a request that does not use one.
 * 3. `ALLOW_DEV_IDENTITY=1` — the local header identity (`x-dev-user`, or the
 *    `dev_user` cookie `/dev-login` sets).
 * 4. The POC portal account (`POC_PASSWORD_LOGIN`, default on), via its cookie.
 *
 * **The dev identity deliberately ranks below the token check.** It used to rank
 * above, on the grounds that offline development should not need the network —
 * and that made `ALLOW_DEV_IDENTITY=1` silently discard every real credential:
 * the dev provider saw no `x-dev-user`, returned "anonymous", and a signed-in DSH
 * Host was told to sign in. Offline work still works, because the token check
 * only performs a request when a token is actually present.
 *
 * Nothing here falls through to a silent `none`: a deployment used to boot with
 * no authenticator at all and answer 401 to every authenticated call, which reads
 * exactly like a bad token. Reaching "authenticate nobody" now requires asking
 * for it.
 */
export function createIdentityProvider(config: Config = getConfig()): IdentityProvider {
  const chain: IdentityProvider[] = []

  if (config.huaqiuIdentity !== undefined) {
    logger.info('identity provider: huaqiu identity endpoint', { url: config.huaqiuIdentity.url })
    chain.push(createHuaqiuIdentityProvider(config.huaqiuIdentity))
  } else {
    logger.info('identity provider: Huaqiu token validation', { url: config.huaqiuValidation.url })
    chain.push(createValidateIdentityProvider(config.huaqiuValidation))
  }

  if (config.allowDevIdentity) {
    logger.warn('dev identity provider enabled: a request without a Huaqiu token may authenticate by header')
    chain.push(createDevIdentityProvider())
  }

  const password = config.passwordLogin
  if (password !== undefined) {
    logger.warn('POC password sign-in enabled for the admin portal', {
      username: password.username,
      disableWith: 'POC_PASSWORD_LOGIN=0',
    })
    chain.push(createPasswordIdentityProvider(password))
  }

  return firstAnswerWins(chain)
}

/**
 * Compose providers so the first non-`null` answer wins.
 *
 * A provider that throws is a *refusal* — a token that is present and rejected —
 * and it stops the chain. That is the property that keeps a later, weaker
 * provider from rescuing a caller the stronger one just turned away.
 */
function firstAnswerWins(providers: readonly IdentityProvider[]): IdentityProvider {
  const [first] = providers
  if (providers.length === 1 && first !== undefined) return first
  return {
    name: providers.map((provider) => provider.name).join('+'),
    enabled: true,
    async resolve(request: Request): Promise<Actor | null> {
      for (const provider of providers) {
        const actor = await provider.resolve(request)
        if (actor !== null) return actor
      }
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
