import Link from 'next/link'
import { pluginListQuerySchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { PluginCard } from './ui'

export const dynamic = 'force-dynamic'

/** Landing page: what the market is, plus the most recently updated plugins. */
export default async function HomePage(): Promise<React.ReactElement> {
  const services = getServices()
  const result = await services.catalog.listPlugins(
    pluginListQuerySchema.parse({ pageSize: '6', sort: 'updated' }),
  )

  return (
    <div className="shell">
      <h1>Approved DSH plugins for hardware engineering</h1>
      <p className="lede">
        Every plugin here was reviewed by Huaqiu and carries an immutable artifact digest. Install
        them from the DSH Plugin Manager — it verifies the digest before extracting anything.
      </p>

      <div className="callout">
        Installing from a client uses the versioned API:{' '}
        <span className="mono">GET /api/v1/plugins/:name/versions/:version</span> returns the artifact
        URL and its SHA-512. The website is for discovery only.
      </div>

      <h2>Recently updated</h2>
      {result.items.length === 0 ? (
        <div className="empty">
          No approved plugins yet. Reviewers publish them from the{' '}
          <Link href="/admin/submissions">submission queue</Link>.
        </div>
      ) : (
        <div className="grid">
          {result.items.map((plugin) => (
            <PluginCard key={plugin.name} plugin={plugin} />
          ))}
        </div>
      )}

      <p className="footer-note">
        {result.total} approved plugin{result.total === 1 ? '' : 's'} ·{' '}
        <Link href="/plugins">browse all</Link>
      </p>
    </div>
  )
}
