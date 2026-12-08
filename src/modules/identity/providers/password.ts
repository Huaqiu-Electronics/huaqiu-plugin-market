/**
 * POC sign-in: one configured account, a password, and a signed cookie.
 *
 * The marketplace otherwise has no login of its own — it consumes Huaqiu
 * identity (spec §7). This provider is the documented exception for the
 * proof-of-concept build: it lets a demo open `/admin/submissions` without a
 * Huaqiu session, using `admin` / `huaqiu` unless the deployment overrides
 * them. It answers only for requests that carry **no** other credential, so a
 * real Huaqiu session always wins and a bad token is never rescued by a cookie.
 *
 * The session is stateless: the cookie is `v1.<payload>.<hmac>`, signed with a
 * key derived from the configured password. Two consequences worth knowing:
 *
 *   - Changing `POC_ADMIN_PASSWORD` invalidates every session already issued,
 *     with no session store and no second secret to rotate.
 *   - This is a POC. It is a single shared account with no lockout and no
 *     per-user audit trail; `POC_PASSWORD_LOGIN=0` removes it entirely.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Actor, IdentityProvider } from '../service'
import { readCookie } from './huaqiu'

/** Cookie that carries a POC session. Separate from every Huaqiu cookie. */
export const POC_SESSION_COOKIE = 'poc_session'

/** Sessions last a working day; the portal is a demo surface, not a console. */
export const POC_SESSION_TTL_SECONDS = 12 * 60 * 60

export interface PasswordLoginOptions {
  readonly username: string
  readonly password: string
  /** Overridable for tests. */
  readonly ttlSeconds?: number
  readonly now?: () => number
}

/**
 * Cookie-signing key.
 *
 * Derived from the credentials rather than stored: there is no secret to
 * distribute, and rotating the password rotates the key, which is exactly the
 * behaviour a demo wants ("changing the password logs everyone out").
 */
function signingKey(options: PasswordLoginOptions): Buffer {
  return createHmac('sha256', 'huaqiu-plugin-market:poc-session')
    .update(`${options.username}\u0000${options.password}`)
    .digest()
}

const b64url = (value: Buffer | string): string => Buffer.from(value).toString('base64url')

/** Constant-time string comparison, tolerant of different lengths. */
function equals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  if (left.length !== right.length) {
    // Still compare, so the timing does not depend on the length alone.
    timingSafeEqual(left, left)
    return false
  }
  return timingSafeEqual(left, right)
}

/**
 * Whether these credentials open the POC session.
 *
 * The username is compared case-insensitively after trimming (it is also the
 * external id the bootstrap grant uses, which is lower-cased) and the password
 * exactly, in constant time.
 */
export function credentialsMatch(
  options: PasswordLoginOptions,
  username: string,
  password: string,
): boolean {
  const userOk = equals(username.trim().toLowerCase(), options.username.trim().toLowerCase())
  const passwordOk = equals(password, options.password)
  // Evaluate both before combining: an early return would leak which half failed.
  return userOk && passwordOk
}

/** Sign a session cookie value for this account. */
export function createSessionToken(options: PasswordLoginOptions): string {
  const now = options.now ?? Date.now
  const ttl = options.ttlSeconds ?? POC_SESSION_TTL_SECONDS
  const payload = b64url(JSON.stringify({ sub: options.username, exp: Math.floor(now() / 1000) + ttl }))
  const signature = createHmac('sha256', signingKey(options)).update(payload).digest('base64url')
  return `v1.${payload}.${signature}`
}

/** The subject of a valid session token, or `undefined` for anything else. */
export function readSessionToken(options: PasswordLoginOptions, token: string | undefined): string | undefined {
  if (token === undefined) return undefined
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== 'v1') return undefined
  const [, payload, signature] = parts as [string, string, string]

  const expected = createHmac('sha256', signingKey(options)).update(payload).digest('base64url')
  if (!equals(signature, expected)) return undefined

  let claims: unknown
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  if (typeof claims !== 'object' || claims === null) return undefined
  const { sub, exp } = claims as { sub?: unknown; exp?: unknown }
  if (typeof sub !== 'string' || sub === '' || typeof exp !== 'number') return undefined
  const now = (options.now ?? Date.now)() / 1000
  if (exp <= now) return undefined
  // A session minted under another account (or another password) is not ours.
  if (!equals(sub.toLowerCase(), options.username.toLowerCase())) return undefined
  return sub
}

/**
 * The provider.
 *
 * An absent, expired, tampered or foreign cookie is an anonymous caller — not a
 * refusal — so an expired session lands on the sign-in form instead of a 401
 * page. Roles are not asserted here: `resolveActor` recomputes them from the
 * persisted row plus the bootstrap grant, which is where this account is an
 * administrator.
 */
export function createPasswordIdentityProvider(options: PasswordLoginOptions): IdentityProvider {
  return {
    name: 'poc-password',
    enabled: true,
    async resolve(request: Request): Promise<Actor | null> {
      const subject = readSessionToken(options, readCookie(request, POC_SESSION_COOKIE)?.trim())
      if (subject === undefined) return null
      return { externalId: subject, displayName: 'Administrator', roles: ['contributor'] }
    },
  }
}
