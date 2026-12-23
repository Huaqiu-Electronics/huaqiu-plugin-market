/**
 * Huaqiu identity proven by the platform's own token check.
 *
 * `GET https://www.eda.cn/api/token/validate?token=<token>` answers
 *
 *   { code: 200000, message: "success", result: false }   // bad token
 *
 * with a **boolean**. That is the only token API the platform documents (the
 * same one `@huaqiu/dsh-auth` uses to decide whether a session is still valid),
 * and it deliberately returns no user id — so this provider separates the two
 * questions a marketplace needs answering:
 *
 *   1. *Is this a live Huaqiu credential?* — decided by the platform, remotely.
 *   2. *Who is holding it?* — attested by the caller in `x-huaqiu-user`, and
 *      only ever read **after** the platform accepted the token.
 *
 * The caller is the DSH Host, which owns the credential and reads the user id
 * from the same session that produced the token. A browser never sees either
 * value: it talks to the Host's own route prefix, not to this service.
 *
 * If a deployment has an endpoint that returns the identity (`HUAQIU_IDENTITY_URL`),
 * that provider is preferred and this one is not built — see `./index.ts`.
 *
 * ### Residual risk, stated plainly
 *
 * Because the platform maps token → boolean only, the user id is an assertion
 * rather than something this service derives. A *modified* Host could present a
 * valid token of its own together with someone else's id. What that buys an
 * attacker is bounded: publication is still gated by review, package-name
 * ownership is first-come, and every submission records the submitting id in
 * the audit trail. Restoring a cryptographic binding needs a token→user endpoint
 * from the platform; when one exists, point `HUAQIU_IDENTITY_URL` at it and the
 * assertion path is no longer reachable.
 */
import { z } from 'zod'
import { logger } from '@/lib/logger'
import { AppError } from '@/lib/errors'
import type { Actor, IdentityProvider } from '../service'
import { readCookie } from './huaqiu'

/** The endpoint `@huaqiu/dsh-auth` validates against (see its `validation.ts`). */
export const DEFAULT_VALIDATE_URL = 'https://www.eda.cn/api/token/validate'

/** The success code of the platform envelope. */
const SUCCESS_CODE = 200000

/**
 * Header carrying the caller's user id.
 *
 * Hyphenated and `x-`prefixed like `x-user-token`, which the Host already sends
 * on the same request; both are stripped by nothing on the way through the
 * reverse proxy, and neither is readable from a browser context.
 */
export const HUAQIU_USER_HEADER = 'x-huaqiu-user'
/** Cookie equivalent, for a same-site portal page that cannot set headers. */
export const HUAQIU_USER_COOKIE = 'huaqiu_user'

/**
 * The answer of the validation endpoint.
 *
 * `result` is modelled as `boolean | object` on purpose: today it is a boolean,
 * and a future platform build that starts returning the resolved user is
 * accepted without a code change on this side.
 */
const validationResponseSchema = z.object({
  code: z.union([z.number(), z.string()]).optional(),
  message: z.string().optional(),
  result: z.union([
    z.boolean(),
    z
      .object({
        userId: z.union([z.string(), z.number()]),
        nickname: z.string().optional(),
        displayName: z.string().optional(),
        name: z.string().optional(),
      })
      .passthrough(),
  ]),
})

export interface ValidateIdentityOptions {
  /** Token-check endpoint; defaults to {@link DEFAULT_VALIDATE_URL}. */
  readonly url?: string
  readonly timeoutMs: number
  /** Injectable for tests. */
  readonly fetchImpl?: typeof fetch
}

/**
 * The token on this request, from the `X-Token` header (the v2 convention), the
 * legacy `x-user-token` header, or the SSO cookie.
 */
function tokenOf(request: Request): string | undefined {
  const value =
    request.headers.get('x-token') ?? request.headers.get('x-user-token') ?? readCookie(request, 'huaqiu_token')
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/**
 * The identity the caller asserts, if any.
 *
 * Never read before the token is accepted: an anonymous request must not be
 * able to seed a user row by naming an id. The display name arrives
 * percent-encoded because header values are byte strings, so a name like "张工"
 * is recoverable rather than dropped by the sender.
 */
function claimedUserOf(request: Request): { id: string; name?: string } | undefined {
  const id = (request.headers.get(HUAQIU_USER_HEADER) ?? readCookie(request, HUAQIU_USER_COOKIE))?.trim()
  if (id === undefined || id === '') return undefined
  const name = (request.headers.get('x-huaqiu-nickname') ?? readCookie(request, 'huaqiu_nickname'))?.trim()
  return name === undefined || name === '' ? { id } : { id, name: decodeURIComponentOr(name) }
}

/** Decode a percent-encoded header value, tolerating one that is already raw. */
function decodeURIComponentOr(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function createValidateIdentityProvider(options: ValidateIdentityOptions): IdentityProvider {
  const doFetch = options.fetchImpl ?? globalThis.fetch
  const endpoint = options.url ?? DEFAULT_VALIDATE_URL

  /** Ask the platform whether the credential is live. Throws for a refusal. */
  async function verify(token: string): Promise<z.infer<typeof validationResponseSchema>> {
    const url = new URL(endpoint)
    url.searchParams.set('token', token)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs)
    let response: Response
    try {
      response = await doFetch(url.toString(), {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      })
    } catch (error) {
      const timedOut = controller.signal.aborted
      logger.warn('Huaqiu token validation could not be performed', {
        timedOut,
        endpoint,
        error: error instanceof Error ? error.message : String(error),
      })
      throw new AppError('unauthorized', 'the Huaqiu token check is unavailable; retry shortly', { status: 503 })
    } finally {
      clearTimeout(timer)
    }

    if (response.status === 401 || response.status === 403) {
      throw new AppError('unauthorized', 'the supplied Huaqiu token is not valid')
    }
    if (!response.ok) {
      throw new AppError('unauthorized', 'the Huaqiu token check rejected the request', { status: 503 })
    }

    const parsed = validationResponseSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      throw new AppError('unauthorized', 'the Huaqiu token check returned an unexpected response', { status: 502 })
    }
    if (parsed.data.code !== undefined && Number(parsed.data.code) !== SUCCESS_CODE) {
      throw new AppError('unauthorized', 'the Huaqiu token check returned an unexpected response', { status: 502 })
    }
    return parsed.data
  }

  return {
    name: 'huaqiu-validate',
    enabled: true,
    async resolve(request: Request): Promise<Actor | null> {
      const token = tokenOf(request)
      // No credential at all is an anonymous caller, not a refusal: the catalog
      // and the published-site pages stay readable without a login.
      if (token === undefined) return null

      const answer = await verify(token)

      // A future platform build that resolves the user itself wins: it is the
      // only answer that needs no attestation from the caller.
      if (typeof answer.result === 'object') {
        const resolved = answer.result
        const displayName = resolved.displayName ?? resolved.nickname ?? resolved.name ?? String(resolved.userId)
        return { externalId: String(resolved.userId), displayName, roles: ['contributor'] }
      }

      if (!answer.result) throw new AppError('unauthorized', 'the supplied Huaqiu token is not valid')

      const claimed = claimedUserOf(request)
      if (claimed === undefined) {
        // The credential is genuine, so this is a client-contract problem: say
        // which header is missing instead of implying the user is signed out.
        throw new AppError('invalid_input', `the ${HUAQIU_USER_HEADER} header is required: the token check does not report who the token belongs to`)
      }
      return { externalId: claimed.id, displayName: claimed.name ?? claimed.id, roles: ['contributor'] }
    },
  }
}
