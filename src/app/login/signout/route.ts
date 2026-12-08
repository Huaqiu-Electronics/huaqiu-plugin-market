/**
 * `POST /login/signout` — drop the POC session and return to the form.
 *
 * POST, not GET: a link that ends a session can be triggered by any third-party
 * page, and a sign-out the visitor did not ask for is still a bug.
 */
import { NextResponse } from 'next/server'
import { POC_SESSION_COOKIE } from '@/modules/identity/providers/password'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  const response = NextResponse.redirect(new URL('/login', request.url), 303)
  // Expire explicitly with the same path the cookie was set under, rather than
  // relying on the helper's default scope.
  response.cookies.set({ name: POC_SESSION_COOKIE, value: '', path: '/', maxAge: 0 })
  return response
}
