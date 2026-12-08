import Link from 'next/link'
import { notFound } from 'next/navigation'
import { packageNameSchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { AppError } from '@/lib/errors'

export const dynamic = 'force-dynamic'

/** Plugin detail: identity, versions, compatibility and install instructions. */
export default async function PluginDetailPage({
  params,
}: {
  params: Promise<{ name: string }>
}): Promise<React.ReactElement> {
  const { name: rawName } = await params
  const name = decodeURIComponent(rawName)
  const parsed = packageNameSchema.safeParse(name)
  if (!parsed.success) notFound()

  const services = getServices()
  const plugin = await services.catalog.getPlugin(parsed.data).catch((error: unknown) => {
    if (error instanceof AppError && error.code === 'not_found') notFound()
    throw error
  })

  const latest = plugin.versions[0]

  return (
    <div className="shell">
      <p className="muted">
        <Link href="/plugins">← All plugins</Link>
      </p>
      <h1>{plugin.displayName}</h1>
      <p className="muted mono">{plugin.name}</p>
      <p className="lede">{plugin.description || 'No description provided.'}</p>

      <div className="panel">
        <dl className="kv">
          <dt>Publisher</dt>
          <dd>{plugin.publisher.name}</dd>
          <dt>Category</dt>
          <dd>
            <span className="badge">{plugin.category}</span>
          </dd>
          <dt>Latest approved version</dt>
          <dd>{latest?.version ?? 'none published'}</dd>
          <dt>DSH compatibility</dt>
          <dd>{latest?.compatibility.dsh ?? 'not declared'}</dd>
          <dt>Plugin Manager requirement</dt>
          <dd>{latest?.compatibility.minManagerVersion ?? 'not declared'}</dd>
          <dt>Source</dt>
          <dd>{plugin.repositoryUrl ?? 'not published'}</dd>
          <dt>Identity</dt>
          <dd className="mono">{plugin.publisher.id}</dd>
        </dl>
      </div>

      <h2>Install</h2>
      <div className="callout">
        Add the plugin from DSH → Plugin Market. The client asks the API for the version below, then
        downloads the ZIP, verifies its SHA-512 and extracts it into a staging directory.
        <br />
        <span className="mono">
          GET /api/v1/plugins/{plugin.name}/versions/{latest?.version ?? '<version>'}
        </span>
      </div>

      <h2>Versions</h2>
      {plugin.versions.length === 0 ? (
        <div className="empty">No approved version yet.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Version</th>
              <th>Published</th>
              <th>DSH</th>
              <th>Release notes</th>
            </tr>
          </thead>
          <tbody>
            {plugin.versions.map((version) => (
              <tr key={version.version}>
                <td className="mono">{version.version}</td>
                <td>{new Date(version.publishedAt).toISOString().slice(0, 10)}</td>
                <td className="mono">{version.compatibility.dsh ?? '—'}</td>
                <td>{version.description ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
