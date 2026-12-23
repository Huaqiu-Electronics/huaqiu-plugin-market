/**
 * Shared presentation pieces for the public marketplace.
 *
 * Server components only: the marketplace pages read the catalog through the
 * service layer, never through its own HTTP API. The website is a discovery
 * surface; the versioned API is for clients.
 */
import Link from 'next/link'
import type { ArtifactSummary, CategoryView, SubmissionView } from '@/contracts'

export function TopBar({ active }: { active?: 'browse' | 'admin' | 'docs' }): React.ReactElement {
  return (
    <header className="topbar">
      <div className="topbar__inner">
        <Link className="topbar__brand" href="/">
          Huaqiu Plugin Market
        </Link>
        <nav className="topbar__nav">
          <Link href="/artifacts" aria-current={active === 'browse' ? 'page' : undefined}>
            Browse
          </Link>
          <Link href="/admin/submissions" aria-current={active === 'admin' ? 'page' : undefined}>
            Admin
          </Link>
          <Link href="/api/v1/artifacts" aria-current={active === 'docs' ? 'page' : undefined}>
            API
          </Link>
        </nav>
      </div>
    </header>
  )
}

export function CategoryFilter({
  value,
  type,
  categories,
}: {
  value?: string
  type?: string
  categories: readonly CategoryView[]
}): React.ReactElement {
  return (
    <form className="toolbar" action="/artifacts" method="get">
      <input type="search" name="q" placeholder="Search artifacts…" aria-label="Search artifacts" defaultValue="" />
      <select name="type" defaultValue={type ?? 'all'} aria-label="Artifact type">
        <option value="all">All types</option>
        <option value="plugin">Plugins</option>
        <option value="skill">Skills</option>
      </select>
      <select name="category" defaultValue={value ?? ''} aria-label="Category">
        <option value="">All categories</option>
        {categories.map((category) => (
          <option key={category.id} value={category.id}>
            {category.name}
          </option>
        ))}
      </select>
      <button type="submit">Filter</button>
    </form>
  )
}

/** One catalog card. */
export function ArtifactCard({ artifact }: { artifact: ArtifactSummary }): React.ReactElement {
  const initial = artifact.displayName.trim().charAt(0).toUpperCase() || '?'
  return (
    <Link className="card" href={`/artifacts/${encodeURIComponent(artifact.id)}`}>
      {artifact.iconUrl === null ? (
        <span className="icon icon--placeholder" aria-hidden="true">
          {initial}
        </span>
      ) : (
        // Icons live on the artifact host, so next/image cannot optimize them.
        // eslint-disable-next-line @next/next/no-img-element
        <img className="icon" src={artifact.iconUrl} alt="" width={40} height={40} />
      )}
      <span className="card__body">
        <span className="card__title">
          {artifact.displayName}
          <span className="badge badge--accent">{artifact.latestVersion}</span>
        </span>
        <span className="card__name">{artifact.name}</span>
        <span className="card__desc">{artifact.shortDescription || 'No description provided.'}</span>
        <span className="badges">
          <span className="badge">{artifact.type}</span>
          <span className="badge">{artifact.categoryId}</span>
          <span className="badge">{artifact.publisher.name}</span>
          {artifact.compatibility.dsh === undefined ? null : (
            <span className="badge">DSH {artifact.compatibility.dsh}</span>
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

/** `2026-12-21 08:45 UTC` — stable across server locales. */
export function formatTimestamp(value: string | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return new Date(value).toISOString().replace('T', ' ').slice(0, 16)
}
