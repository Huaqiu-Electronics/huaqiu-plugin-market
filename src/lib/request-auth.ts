/**
 * Request-level identity and rate limiting.
 *
 * Behind the production reverse proxy the client address arrives in
 * `x-forwarded-for`; taking the first hop is the documented assumption (see
 * `docs/architecture.md`). Without a proxy, the header is client-controlled, so
 * it is used only as a rate-limit bucket key — never as an authorization input.
 */
import { AppError } from './errors'
import type { Services } from './container'
import { resolveActor } from '@/modules/identity'
import type { Actor } from '@/modules/identity/service'

/** Best-effort client address for rate limiting. */
export function clientAddress(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded !== null) {
    const first = forwarded.split(',')[0]?.trim()
    if (first !== undefined && first !== '') return first
  }
  return request.headers.get('x-real-ip')?.trim() || 'unknown'
}

/** Resolve the caller, refusing a burst that exceeds the identity budget. */
export async function actorOf(request: Request, services: Services): Promise<Actor | null> {
  services.identityLimiter.take(`identity:${clientAddress(request)}`)
  return resolveActor(request, services.repository, services.identity, services.config)
}

/**
 * Spend one submission token for this caller.
 *
 * Keyed by identity when authenticated, by address otherwise: a contributor
 * cannot escape their budget by changing networks, and an anonymous burst cannot
 * exhaust a signed-in contributor's.
 */
export function spendSubmissionToken(actor: Actor | null, request: Request, services: Services): void {
  const key = actor === null ? `anon:${clientAddress(request)}` : `user:${actor.externalId}`
  try {
    services.submissionLimiter.take(key)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('rate_limited', 'too many submissions; retry shortly', { status: 429 })
  }
}
