/**
 * Shared presentation pieces for the public marketplace.
 *
 * Server components only: the marketplace pages read the catalog through the
 * service layer, never through its own HTTP API (spec §8 — the website is a
 * discovery surface, the API is for clients).
 */
import Link from 'next/link'
import type { PluginSummary, SubmissionView } from '@/contracts'
import { CATEGORIES } from '@/contracts'

export function TopBar({ active }: { active?: 'browse' | 'admin' | 'docs' }): React.ReactElement {
  return (
    <header className="topbar">
      <div className="topbar__inner">
        <Link className="topbar__brand" href="/">
          Huaqiu Plugin Market
        </Link>
        <nav className="topbar__nav">
          <Link href="/plugins" aria-current={active === 'browse' ? 'page' : undefined}>
            Browse
          </Link>
          <Link href="/admin/submissions" aria-current={active === 'admin' ? 'page' : undefined}>
            Admin
          </Link>
          <Link href="/api/v1/plugins" aria-current={active === 'docs' ? 'page' : undefined}>
            API
          </Link>
        </nav>
      </div>
    </header>
  )
}

export function CategoryFilter({ value }: { value?: string }): React.ReactElement {
  return (
    <form className="toolbar" action="/plugins" method="get">
      <input
        type="search"
        name="q"
        placeholder="Search plugins…"
        aria-label="Search plugins"
        defaultValue=""
      />
      <select name="category" defaultValue={value ?? ''} aria-label="Category">
        <option value="">All categories</option>
        {CATEGORIES.map((category) => (
          <option key={category} value={category}>
            {category}
          </option>
        ))}
      </select>
      <button type="submit">Filter</button>
    </form>
  )
}

/** One catalog card. */
export function PluginCard({ plugin }: { plugin: PluginSummary }): React.ReactElement {
  const initial = plugin.displayName.trim().charAt(0).toUpperCase() || '?'
  return (
    <Link className="card" href={`/plugins/${encodeURIComponent(plugin.name)}`}>
      {plugin.iconUrl === null ? (
        <span className="icon icon--placeholder" aria-hidden="true">
          {initial}
        </span>
      ) : (
        // Icons live on the artifact host, so next/image cannot optimize them.
        // eslint-disable-next-line @next/next/no-img-element
        <img className="icon" src={plugin.iconUrl} alt="" width={40} height={40} />
      )}
      <span className="card__body">
        <span className="card__title">
          {plugin.displayName}
          {plugin.latestVersion === undefined ? null : (
            <span className="badge badge--accent">{plugin.latestVersion}</span>
          )}
        </span>
        <span className="card__name">{plugin.name}</span>
        <span className="card__desc">{plugin.description || 'No description provided.'}</span>
        <span className="badges">
          <span className="badge">{plugin.category}</span>
          <span className="badge">{plugin.publisher.name}</span>
          {plugin.compatibility?.dsh === undefined ? null : (
            <span className="badge">DSH {plugin.compatibility.dsh}</span>
          )}
        </span>
      </span>
    </Link>
  )
}

const STATUS_CLASS: Record<SubmissionView['status'], string> = {
  submitted: 'badge',
  under_review: 'badge badge--accent',
  approved: 'badge badge--success',
  rejected: 'badge badge--danger',
  withdrawn: 'badge badge--warning',
}

export function StatusBadge({ status }: { status: SubmissionView['status'] }): React.ReactElement {
  return <span className={STATUS_CLASS[status]}>{status.replace('_', ' ')}</span>
}

export function Empty({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="empty">{children}</div>
}
