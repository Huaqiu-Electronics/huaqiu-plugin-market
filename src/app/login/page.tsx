/**
 * POC sign-in form.
 *
 * A single configured account (`admin` / `huaqiu` by default) so a demo can open
 * the review queue without a Huaqiu session. It is not an identity integration:
 * it exists because the POC has to be walkable, and it disappears when
 * `POC_PASSWORD_LOGIN=0` (in which case this route 404s rather than showing a
 * form that cannot work).
 */
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { TopBar } from '@/app/(marketplace)/ui'
import { DEFAULT_POC_PASSWORD, getConfig } from '@/lib/config'
import { safeRedirectPath } from '@/lib/redirect'
import { currentActor } from '@/lib/admin-session'
import { isReviewer } from '@/modules/identity/service'

export const dynamic = 'force-dynamic'

export default async function AdminLoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<React.ReactElement> {
  const config = getConfig()
  const account = config.passwordLogin
  if (account === undefined) notFound()

  const params = await searchParams
  const next = safeRedirectPath(typeof params.next === 'string' ? params.next : undefined)
  const failed = params.error === '1'

  // Already signed in as a reviewer: no point showing a form.
  const actor = await currentActor()
  if (isReviewer(actor)) redirect(next)

  return (
    <>
      <TopBar active="admin" />
      <div className="shell">
        <h1>Sign in</h1>
        <p className="lede">
          Review queue access for the POC build. This account is configured by the deployment; it is
          not a Huaqiu SSO session.
        </p>

        {failed ? (
          <div className="callout callout--warning" role="alert">
            That username and password did not match.
          </div>
        ) : null}

        <form className="stack" action="/login/submit" method="post" style={{ maxWidth: '22rem' }}>
          <input type="hidden" name="next" value={next} />
          <label className="stack" style={{ gap: '0.35rem' }}>
            <span className="muted">Username</span>
            <input type="text" name="username" defaultValue={account.username} autoComplete="username" required />
          </label>
          <label className="stack" style={{ gap: '0.35rem' }}>
            <span className="muted">Password</span>
            <input type="password" name="password" autoComplete="current-password" required autoFocus />
          </label>
          <button type="submit">Sign in</button>
        </form>

        {account.password === DEFAULT_POC_PASSWORD ? (
          <p className="footer-note">
            Default POC account: <span className="mono">{account.username}</span> /{' '}
            <span className="mono">{DEFAULT_POC_PASSWORD}</span> — change <span className="mono">POC_ADMIN_PASSWORD</span>{' '}
            before this is reachable by anyone outside the POC.
          </p>
        ) : null}

        <p className="footer-note">
          <Link href="/plugins">Back to the catalog</Link>
          {config.allowDevIdentity ? (
            <>
              {' · '}
              <Link href="/dev-login?user=reviewer&roles=admin&next=/admin/submissions">local identity switch</Link>
            </>
          ) : null}
        </p>
      </div>
    </>
  )
}
