import { pluginListQuerySchema } from '@/contracts'
import { currentActor } from '@/lib/admin-session'
import { getServices } from '@/lib/container'
import { isAdmin, isReviewer } from '@/modules/identity/service'
import { Empty } from '@/app/(marketplace)/ui'
import { withdrawPluginByName } from '../actions'

export const dynamic = 'force-dynamic'

/** Plugin administration: identity ownership, publication state, withdrawal. */
export default async function AdminPluginsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<React.ReactElement> {
  const actor = await currentActor()
  if (!isReviewer(actor)) return <Empty>Sign in as a reviewer to use this page.</Empty>

  const query = await searchParams
  const error = typeof query.error === 'string' ? query.error : undefined
  const result = await getServices().catalog.listPlugins(pluginListQuerySchema.parse({ pageSize: '100' }))

  return (
    <>
      <h1>Plugins</h1>
      <p className="lede">
        Withdrawal hides a plugin from the catalog without deleting any row. Only an administrator may
        withdraw.
      </p>
      {error === undefined ? null : <div className="callout callout--warning">{error}</div>}

      {result.items.length === 0 ? (
        <Empty>No plugins yet.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Publisher</th>
              <th>Category</th>
              <th>Latest</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((plugin) => (
              <tr key={plugin.name}>
                <td>
                  <div>{plugin.displayName}</div>
                  <div className="mono muted">{plugin.name}</div>
                </td>
                <td>{plugin.publisher.name}</td>
                <td>{plugin.category}</td>
                <td className="mono">{plugin.latestVersion ?? '—'}</td>
                <td>
                  {isAdmin(actor) ? (
                    <form action={withdrawPluginByName}>
                      <input type="hidden" name="name" value={plugin.name} />
                      <button type="submit" className="danger">
                        Withdraw
                      </button>
                    </form>
                  ) : (
                    <span className="muted">admin only</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
