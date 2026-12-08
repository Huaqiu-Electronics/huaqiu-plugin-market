import Link from 'next/link'
import { TopBar } from '@/app/(marketplace)/ui'
import { currentActor } from '@/lib/admin-session'
import { isReviewer } from '@/modules/identity/service'

/**
 * Admin shell. The role check here is a courtesy: every action and every API
 * route re-checks server-side (spec §7 — never trust the browser's claim).
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }): Promise<React.ReactElement> {
  const actor = await currentActor()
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
        </nav>
        {isReviewer(actor) ? (
          children
        ) : (
          <div className="callout callout--warning">
            This portal requires the reviewer or admin role. Sign in through Huaqiu SSO; in a local
            checkout visit <span className="mono">/dev-login?user=reviewer&amp;roles=admin</span>.
          </div>
        )}
      </div>
    </>
  )
}
