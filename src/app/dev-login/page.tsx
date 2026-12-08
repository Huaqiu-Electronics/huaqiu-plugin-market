/**
 * Local-only identity switch.
 *
 * Sets the dev identity cookies so the portal can be used from a browser, which
 * cannot send custom headers on a navigation. Refuses outright unless the
 * deployment enabled `ALLOW_DEV_IDENTITY` — in production this route 404s.
 */
import { cookies } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { getConfig } from '@/lib/config'

export const dynamic = 'force-dynamic'

const KNOWN_ROLES = new Set(['contributor', 'reviewer', 'admin'])

export default async function DevLoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<React.ReactElement> {
  const config = getConfig()
  if (!config.allowDevIdentity) notFound()

  const params = await searchParams
  const user = typeof params.user === 'string' ? params.user.trim() : ''
  if (user !== '') {
    const roles = (typeof params.roles === 'string' ? params.roles : '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => KNOWN_ROLES.has(entry))
    const jar = await cookies()
    jar.set('dev_user', user, { httpOnly: true, sameSite: 'lax', path: '/' })
    jar.set('dev_roles', roles.length > 0 ? roles.join(',') : 'contributor', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    })
    redirect(typeof params.next === 'string' ? params.next : '/admin/submissions')
  }

  return (
    <div className="shell">
      <h1>Local identity</h1>
      <p className="lede">
        Development only. Pick an identity to sign in as; the marketplace will treat its role claim as
        a bootstrap grant.
      </p>
      <div className="stack">
        <a href="/dev-login?user=alice&roles=contributor">alice · contributor</a>
        <a href="/dev-login?user=reviewer&roles=reviewer">reviewer · reviewer</a>
        <a href="/dev-login?user=admin&roles=admin">admin · admin</a>
      </div>
    </div>
  )
}
