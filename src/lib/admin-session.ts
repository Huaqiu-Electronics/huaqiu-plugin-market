/**
 * Admin session helpers for server components and server actions.
 *
 * A server component has no `Request`, only the ambient `headers()`; this module
 * turns that into the same actor the API routes resolve, so the portal and the
 * API can never disagree about who is asking.
 */
import { headers } from 'next/headers'
import { getServices } from './container'
import { resolveActor } from '@/modules/identity'
import type { Actor } from '@/modules/identity/service'

/** The actor behind the current server render or action, or `null`. */
export async function currentActor(): Promise<Actor | null> {
  const incoming = await headers()
  const bag: Record<string, string> = {}
  for (const [key, value] of incoming.entries()) bag[key] = value
  const request = new Request('http://marketplace.internal/', { headers: new Headers(bag) })
  const services = getServices()
  return resolveActor(request, services.repository, services.identity, services.config)
}
