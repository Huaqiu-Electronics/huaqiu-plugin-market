/**
 * Identity and authorization.
 *
 * The marketplace runs no login of its own (spec §7): it resolves an actor from
 * the Huaqiu identity service, then enforces roles server-side. Role names and
 * user ids supplied by a browser are never trusted.
 */
import { forbidden, unauthorized } from '@/lib/errors'
import type { Role } from '../types'

/** The authenticated caller, as resolved from a request. */
export interface Actor {
  readonly externalId: string
  readonly displayName: string
  readonly roles: readonly Role[]
}

/**
 * Turns a request into an actor, or `null` for an anonymous caller.
 *
 * Implementations must not trust a role claim from the request body; role
 * assignment belongs to {@link resolveRoles} plus the persisted user row.
 */
export interface IdentityProvider {
  readonly name: string
  resolve(request: Request): Promise<Actor | null>
  /**
   * True when the provider can authenticate at all in this deployment. A
   * provider with no configured endpoint reports false so the UI can say so
   * instead of pretending the visitor is anonymous by choice.
   */
  readonly enabled: boolean
}

const ROLE_RANK: Record<Role, number> = { contributor: 1, reviewer: 2, admin: 3 }

/** Whether `actor` holds `role` or a stronger one. */
export function hasRole(actor: Actor | null, role: Role): boolean {
  if (actor === null) return false
  return actor.roles.some((held) => ROLE_RANK[held] >= ROLE_RANK[role])
}

export const isAdmin = (actor: Actor | null): boolean => hasRole(actor, 'admin')
export const isReviewer = (actor: Actor | null): boolean => hasRole(actor, 'reviewer')

/** Require any authenticated caller. */
export function requireActor(actor: Actor | null): Actor {
  if (actor === null) throw unauthorized()
  return actor
}

/** Require a capability, with a message that names the missing role. */
export function requireRole(actor: Actor | null, role: Role): Actor {
  const resolved = requireActor(actor)
  if (!hasRole(resolved, role)) throw forbidden(`this action requires the ${role} role`)
  return resolved
}

/**
 * Roles for an identity: the persisted row's roles, plus any bootstrap grant
 * from configuration. A bootstrap grant only ever ADDS a role, so revoking it
 * in configuration removes it on the next request rather than persisting.
 */
export function resolveRoles(
  externalId: string,
  persisted: readonly Role[],
  bootstrap: { readonly adminUserIds: readonly string[]; readonly reviewerUserIds: readonly string[] },
): Role[] {
  const roles = new Set<Role>(persisted)
  roles.add('contributor')
  if (bootstrap.reviewerUserIds.includes(externalId.toLowerCase())) roles.add('reviewer')
  if (bootstrap.adminUserIds.includes(externalId.toLowerCase())) {
    roles.add('reviewer')
    roles.add('admin')
  }
  return [...roles]
}
