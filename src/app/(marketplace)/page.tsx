import Link from 'next/link'
import { artifactListQuerySchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { ArtifactCard } from './ui'

export const dynamic = 'force-dynamic'

/** Landing page: what the market is, plus the most recently updated artifacts. */
export default async function HomePage(): Promise<React.ReactElement> {
  const services = getServices()
  const result = await services.catalog.listArtifacts(
    artifactListQuerySchema.parse({ pageSize: '6', sort: 'updated' }),
  )

  return (
    <div className="shell">
      <h1>Approved DSH plugins and skills for hardware engineering</h1>
      <p className="lede">
        Every artifact here was reviewed by Huaqiu and carries an immutable artifact digest. Plugins
        install through the DSH Plugin Manager; skills install through the native DSH skill
        filesystem. Both verify the digest before touching your workspace.
      </p>

      <div className="callout">
        Installing from a client uses the versioned API:{' '}
        <span className="mono">GET /api/v1/artifacts/:id/versions/:version</span> returns the artifact
        URL and its SHA-512. The website is for discovery only.
      </div>

      <h2>Recently updated</h2>
      {result.items.length === 0 ? (
        <div className="empty">
          No approved artifacts yet. Reviewers publish them from the{' '}
          <Link href="/admin/submissions">submission queue</Link>.
        </div>
      ) : (
        <div className="grid">
          {result.items.map((artifact) => (
            <ArtifactCard key={artifact.id} artifact={artifact} />
          ))}
        </div>
      )}

      <p className="footer-note">
        {result.total} approved artifact{result.total === 1 ? '' : 's'} ·{' '}
        <Link href="/artifacts">browse all</Link>
      </p>
    </div>
  )
}
