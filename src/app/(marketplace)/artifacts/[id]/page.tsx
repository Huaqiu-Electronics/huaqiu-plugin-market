import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getServices } from '@/lib/container'
import { AppError } from '@/lib/errors'
import { formatTimestamp } from '../../ui'

export const dynamic = 'force-dynamic'

/** Artifact detail: identity, versions, compatibility and install instructions. */
export default async function ArtifactDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}): Promise<React.ReactElement> {
  const { id } = await params
  const services = getServices()
  const artifact = await services.catalog.getArtifact(decodeURIComponent(id)).catch((error: unknown) => {
    if (error instanceof AppError && error.code === 'not_found') notFound()
    throw error
  })

  const latest = artifact.versions[0]

  return (
    <div className="shell">
      <p className="muted">
        <Link href="/artifacts">← All artifacts</Link>
      </p>
      <h1>
        {artifact.displayName} <span className="badge">{artifact.type}</span>
      </h1>
      <p className="muted mono">{artifact.name}</p>
      <p className="lede">{artifact.shortDescription || 'No description provided.'}</p>

      <div className="panel">
        <dl className="kv">
          <dt>Publisher</dt>
          <dd>{artifact.publisher.name}</dd>
          <dt>Category</dt>
          <dd>
            <span className="badge">{artifact.categoryId}</span>
          </dd>
          <dt>License</dt>
          <dd>{artifact.license === 'Other' && artifact.licenseName ? artifact.licenseName : artifact.license}</dd>
          <dt>Latest approved version</dt>
          <dd>{latest?.version ?? 'none published'}</dd>
          <dt>DSH compatibility</dt>
          <dd>{latest?.compatibility.dsh ?? 'not declared'}</dd>
          <dt>Plugin Manager requirement</dt>
          <dd>{latest?.compatibility.minManagerVersion ?? 'not declared'}</dd>
          <dt>Source</dt>
          <dd>{artifact.repositoryUrl ?? 'not published'}</dd>
          <dt>Updated</dt>
          <dd>{formatTimestamp(artifact.updatedAt)}</dd>
        </dl>
      </div>

      <h2>Install</h2>
      <div className="callout">
        Add the {artifact.type} from DSH → Plugin Market. The client asks the API for the version
        below, then downloads the ZIP, verifies its SHA-512 and installs it through{' '}
        {artifact.type === 'plugin' ? 'the DSH Plugin Manager' : 'the native DSH skill filesystem'}.
        <br />
        <span className="mono">
          GET /api/v1/artifacts/{artifact.id}/versions/{latest?.version ?? '<version>'}
        </span>
      </div>

      <h2>Versions</h2>
      {artifact.versions.length === 0 ? (
        <div className="empty">No approved version yet.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Version</th>
              <th>Published</th>
              <th>Size</th>
              <th>DSH</th>
              <th>Release notes</th>
            </tr>
          </thead>
          <tbody>
            {artifact.versions.map((version) => (
              <tr key={version.version}>
                <td className="mono">{version.version}</td>
                <td>{formatTimestamp(version.publishedAt)}</td>
                <td className="mono">{version.size} B</td>
                <td className="mono">{version.compatibility.dsh ?? '—'}</td>
                <td>{version.releaseNotes ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
