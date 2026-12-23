import Link from 'next/link'
import { redirect } from 'next/navigation'
import { submissionListQuerySchema, type SubmissionStatus } from '@/contracts'
import { currentActor } from '@/lib/admin-session'
import { getServices } from '@/lib/container'
import { isReviewer } from '@/modules/identity/service'
import { Empty, StatusBadge, formatTimestamp } from '@/app/(marketplace)/ui'

export const dynamic = 'force-dynamic'

const STATUSES: readonly SubmissionStatus[] = ['submitted', 'under_review', 'approved', 'rejected', 'withdrawn']

/** The review queue: newest first, filterable by status and artifact type. */
export default async function AdminSubmissionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<React.ReactElement> {
  const actor = await currentActor()
  if (!isReviewer(actor)) return <Empty>Sign in as a reviewer to use this page.</Empty>

  const params = await searchParams
  const status = typeof params.status === 'string' ? params.status : undefined
  const type = typeof params.type === 'string' ? params.type : undefined
  const parsed = submissionListQuerySchema.safeParse({
    pageSize: '50',
    ...(status === undefined ? {} : { status }),
    ...(type === undefined ? {} : { type }),
  })
  if (!parsed.success) redirect('/admin/submissions')

  const result = await getServices().review.queue(parsed.data, actor)

  const href = (next: { status?: string; type?: string }): string => {
    const search = new URLSearchParams()
    const nextStatus = next.status ?? status
    const nextType = next.type ?? type
    if (nextStatus !== undefined) search.set('status', nextStatus)
    if (nextType !== undefined) search.set('type', nextType)
    const query = search.toString()
    return query === '' ? '/admin/submissions' : `/admin/submissions?${query}`
  }

  return (
    <>
      <h1>Submission queue</h1>
      <p className="lede">
        Approving publishes the version and makes it discoverable within one transaction; rejecting
        records the reason and leaves it unpublished. The artifact name downloads the uploaded ZIP;
        use <strong>Open</strong> to review the submission.
      </p>

      <div className="toolbar">
        <Link href={href({ status: undefined, type: undefined })}>All</Link>
        {STATUSES.map((value) => (
          <Link key={value} href={href({ status: value })}>
            {value.replace('_', ' ')}
          </Link>
        ))}
        <span style={{ marginLeft: 'auto' }} />
        <Link href={href({ type: undefined })}>All types</Link>
        <Link href={href({ type: 'plugin' })}>Plugins</Link>
        <Link href={href({ type: 'skill' })}>Skills</Link>
      </div>

      {result.items.length === 0 ? (
        <Empty>No submissions in this state.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Artifact</th>
              <th>Type</th>
              <th>Version</th>
              <th>Status</th>
              <th>Submitted</th>
              <th>Artifact</th>
              <th>Review</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((submission) => (
              <tr key={submission.id}>
                <td>
                  {/* A plain anchor: the route answers with an attachment, so the
                      page underneath stays exactly where it was. */}
                  <a
                    href={`/admin/submissions/${submission.id}/artifact`}
                    title={`Download ${submission.name} ${submission.version}`}
                  >
                    {submission.displayName}
                  </a>
                  <div className="muted mono">{submission.name}</div>
                </td>
                <td>
                  <span className="badge">{submission.type}</span>
                </td>
                <td className="mono">{submission.version}</td>
                <td>
                  <StatusBadge status={submission.status} />
                </td>
                <td>{formatTimestamp(submission.submittedAt)}</td>
                <td className="mono">
                  {submission.artifact.size} B · {submission.artifact.sha512.slice(0, 16)}…
                </td>
                <td>
                  <Link href={`/admin/submissions/${submission.id}`}>Open</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
