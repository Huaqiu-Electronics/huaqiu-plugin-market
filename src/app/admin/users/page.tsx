import { currentActor } from '@/lib/admin-session'
import { getServices } from '@/lib/container'
import { isReviewer } from '@/modules/identity/service'
import { Empty } from '@/app/(marketplace)/ui'

export const dynamic = 'force-dynamic'

/**
 * Contributors: the identity rows the marketplace created on first submission.
 *
 * Read-only by design — roles come from the Huaqiu identity service plus the
 * deployment's bootstrap lists, not from this portal (spec §7).
 */
export default async function AdminUsersPage(): Promise<React.ReactElement> {
  const actor = await currentActor()
  if (!isReviewer(actor)) return <Empty>Sign in as a reviewer to use this page.</Empty>

  const page = await getServices().repository.listUsers({ skip: 0, take: 200 })

  return (
    <>
      <h1>Contributors</h1>
      <p className="lede">
        Identity rows are created on first authenticated request. Roles are resolved server-side from
        the identity service and the deployment's bootstrap lists.
      </p>
      {page.items.length === 0 ? (
        <Empty>Nobody has submitted a plugin yet.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>External identity</th>
              <th>Roles</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((user) => (
              <tr key={user.id}>
                <td>{user.displayName}</td>
                <td className="mono">{user.externalId}</td>
                <td>{user.roles.join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
