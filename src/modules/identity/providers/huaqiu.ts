/**
 * Huaqiu identity provider.
 *
 * The token the DSH Host already holds (`x-user-token`, the header the EDA
 * toolchain uses) is verified against the Huaqiu identity endpoint, which
 * answers with the canonical user id and display name. Nothing about the user is
 * derived from the request body or from client-supplied claims.
 *
 * A browser navigation cannot set a custom header, so the same token is also
 * accepted from the `huaqiu_token` cookie — which is how an SSO front end hands
 * the identity to the portal. The cookie is treated exactly like the header: an
 * opaque token that only the identity service can validate.
 */
import { z } from 'zod'
import { logger } from '@/lib/logger'
import { AppError } from '@/lib/errors'
import type { Actor, IdentityProvider } from '../service'

const identityResponseSchema = z.object({
  userId: z.union([z.string(), z.number()]).transform((value) => String(value)),
  nickname: z.string().optional(),
  displayName: z.string().optional(),
})

/** Read one cookie value without pulling in a cookie parser. */
export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie')
  if (header === null) return undefined
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1) continue
    if (part.slice(0, separator).trim() !== name) continue
    return decodeURIComponent(part.slice(separator + 1).trim())
  }
  return undefined
}

export interface HuaqiuIdentityOptions {
  readonly url: string
  readonly timeoutMs: number
  /** Injectable for tests. */
  readonly fetchImpl?: typeof fetch
}

/**
 * Resolve the caller's Huaqiu identity from the `x-user-token` header.
 *
 * A missing header is anonymous. A present but rejected token is a 401 — never
 * silently anonymous, because a contributor who submitted with a stale token
 * must learn that the token is stale.
 */
export function createHuaqiuIdentityProvider(options: HuaqiuIdentityOptions): IdentityProvider {
  const doFetch = options.fetchImpl ?? globalThis.fetch

  return {
    name: 'huaqiu',
    enabled: true,
    async resolve(request: Request): Promise<Actor | null> {
      const token = (
        request.headers.get('x-token') ??
        request.headers.get('x-user-token') ??
        readCookie(request, 'huaqiu_token')
      )?.trim()
      if (token === undefined || token === '') return null

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), options.timeoutMs)
      let response: Response
      try {
        response = await doFetch(options.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token }),
          signal: controller.signal,
        })
      } catch (error) {
        const timedOut = controller.signal.aborted
        logger.warn('identity verification failed', {
          timedOut,
          error: error instanceof Error ? error.message : String(error),
        })
        throw new AppError('unauthorized', 'the identity service is unavailable; retry shortly', { status: 503 })
      } finally {
        clearTimeout(timer)
      }

      if (response.status === 401 || response.status === 403) {
        throw new AppError('unauthorized', 'the supplied Huaqiu token is not valid')
      }
      if (!response.ok) {
        throw new AppError('unauthorized', 'the identity service rejected the verification request', { status: 503 })
      }

      const parsed = identityResponseSchema.safeParse(await response.json().catch(() => null))
      if (!parsed.success) {
        throw new AppError('unauthorized', 'the identity service returned an unexpected response', { status: 502 })
      }
      const displayName = parsed.data.displayName ?? parsed.data.nickname ?? parsed.data.userId
      return {
        externalId: parsed.data.userId,
        displayName,
        // Roles come from the user row and configuration, never from the token.
        roles: ['contributor'],
      }
    },
  }
}
