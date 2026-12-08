/**
 * Development identity provider.
 *
 * Enabled only by `ALLOW_DEV_IDENTITY=1`, which production configuration
 * refuses. It exists so the local Next.js loop and the automated suite can act
 * as a contributor, a reviewer or an administrator without standing up an
 * identity service:
 *
 *   x-dev-user: alice          (required to be anyone)
 *   x-dev-roles: admin,reviewer (optional; default contributor)
 *
 * A browser cannot set headers on a navigation, so the same two facts are also
 * read from the `dev_user` / `dev_roles` cookies that `/dev-login` sets.
 *
 * The header names match the roles `resolveRoles` understands, but they are
 * still re-resolved against the persisted user row downstream.
 */
import type { Actor, IdentityProvider } from '../service'
import type { Role } from '../../types'
import { readCookie } from './huaqiu'

const KNOWN_ROLES: readonly Role[] = ['contributor', 'reviewer', 'admin']

export function createDevIdentityProvider(): IdentityProvider {
  return {
    name: 'dev',
    enabled: true,
    async resolve(request: Request): Promise<Actor | null> {
      const externalId = (request.headers.get('x-dev-user') ?? readCookie(request, 'dev_user'))?.trim()
      if (externalId === undefined || externalId === '') return null
      const claimed = (request.headers.get('x-dev-roles') ?? readCookie(request, 'dev_roles') ?? '')
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry): entry is Role => (KNOWN_ROLES as readonly string[]).includes(entry))
      return {
        externalId,
        displayName: request.headers.get('x-dev-name')?.trim() || readCookie(request, 'dev_name') || externalId,
        roles: claimed.length > 0 ? claimed : ['contributor'],
      }
    },
  }
}
