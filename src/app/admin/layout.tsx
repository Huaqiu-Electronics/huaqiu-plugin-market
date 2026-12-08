import Link from 'next/link'
import { TopBar } from '@/app/(marketplace)/ui'
import { currentActor } from '@/lib/admin-session'
import { getConfig } from '@/lib/config'
import { isReviewer } from '@/modules/identity/service'

/**
 * Admin shell. The role check here is a courtesy: every action and every API
 * route re-checks server-side (spec §7 — never trust the browser's claim).
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }): Promise<React.ReactElement> {
  const actor = await currentActor()
  const config = getConfig()
  // With the POC account switched off there is nothing to sign in to here: the
  // portal falls back to whatever identity provider the deployment configured.
  const passwordLogin = config.passwordLogin !== undefined

  return (
    <>
      <TopBar active="admin" />
      <div className="shell">
        <nav className="toolbar">
          <Link href="/admin/submissions">Submission queue</Link>
          <Link href="/admin/plugins">Plugins</Link>
          <Link href="/admin/users">Contributors</Link>
          <span className="muted" style={{ marginLeft: 'auto' }}>
            {actor === null
              ? 'not signed in'
              : `${actor.displayName} · ${actor.roles.join(', ')}`}
          </span>
          {!passwordLogin ? null : actor === null ? (
            <Link href="/login">Sign in</Link>
          ) : (
            <form action="/login/signout" method="post">
              <button type="submit" className="signout">
                Sign out
              </button>
            </form>
          )}
        </nav>
        {isReviewer(actor) ? (
          children
        ) : (
          <div className="callout callout--warning">
            This portal requires the reviewer or admin role.{' '}
            {passwordLogin ? (
              <>
                <Link href="/login">Sign in</Link> to continue.
              </>
            ) : (
              <>
                Sign in through Huaqiu SSO
                {config.allowDevIdentity ? (
                  <>
                    ; in a local checkout visit{' '}
                    <span className="mono">/dev-login?user=reviewer&amp;roles=admin</span>
                  </>
                ) : null}
                .
              </>
            )}
          </div>
        )}
      </div>
    </>
  )
}
