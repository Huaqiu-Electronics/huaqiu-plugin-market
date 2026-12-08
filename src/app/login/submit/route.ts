/**
 * `POST /login/submit` — exchange the POC credentials for a session cookie.
 *
 * A route handler rather than a server action on purpose: the whole interaction
 * is "validate two fields, set one cookie, redirect", and doing it here keeps it
 * a plain HTML form post that works with JavaScript disabled and can be checked
 * from a terminal.
 */
import { NextResponse } from 'next/server'
import { getConfig } from '@/lib/config'
import { safeRedirectPath } from '@/lib/redirect'
import {
  POC_SESSION_COOKIE,
  POC_SESSION_TTL_SECONDS,
  createSessionToken,
  credentialsMatch,
} from '@/modules/identity/providers/password'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  const config = getConfig()
  const account = config.passwordLogin
  // Gone entirely when the affordance is switched off — an authenticator that
  // cannot be disabled is worse than no authenticator.
  if (account === undefined) {
    return new NextResponse('POC sign-in is disabled', { status: 404 })
  }

  const form = await request.formData().catch(() => null)
  if (form === null) return new NextResponse('expected a form post', { status: 400 })

  const rawNext = form.get('next')
  const next = safeRedirectPath(typeof rawNext === 'string' ? rawNext : null)
  const username = form.get('username')
  const password = form.get('password')

  if (typeof username !== 'string' || typeof password !== 'string' || !credentialsMatch(account, username, password)) {
    const back = new URL('/login', request.url)
    back.searchParams.set('error', '1')
    back.searchParams.set('next', next)
    return NextResponse.redirect(back, 303)
  }

  const response = NextResponse.redirect(new URL(next, request.url), 303)
  response.cookies.set({
    name: POC_SESSION_COOKIE,
    value: createSessionToken(account),
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    // Secure only when the deployment really is https, or a local http demo
    // would never receive the cookie back.
    secure: config.publicBaseUrl.startsWith('https://'),
    maxAge: POC_SESSION_TTL_SECONDS,
  })
  return response
}
