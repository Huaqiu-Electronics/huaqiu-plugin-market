import Link from 'next/link'
import { redirect } from 'next/navigation'
import { submissionListQuerySchema, type SubmissionStatus } from '@/contracts'
import { currentActor } from '@/lib/admin-session'
import { getServices } from '@/lib/container'
import { isReviewer } from '@/modules/identity/service'
import { Empty, StatusBadge } from '@/app/(marketplace)/ui'

export const dynamic = 'force-dynamic'

const STATUSES: readonly SubmissionStatus[] = ['submitted', 'under_review', 'approved', 'rejected', 'withdrawn']

/** The review queue: newest first, filterable by status. */
export default async function AdminSubmissionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<React.ReactElement> {
  const actor = await currentActor()
  if (!isReviewer(actor)) return <Empty>Sign in as a reviewer to use this page.</Empty>

  const params = await searchParams
  const status = typeof params.status === 'string' ? params.status : undefined
  const parsed = submissionListQuerySchema.safeParse({
    pageSize: '50',
    ...(status === undefined ? {} : { status }),
  })
  if (!parsed.success) redirect('/admin/submissions')

  const result = await getServices().review.queue(parsed.data, actor)

  return (
    <>
      <h1>Submission queue</h1>
      <p className="lede">
        Approving publishes the version and makes it discoverable within one transaction; rejecting
        records the reason and leaves it unpublished. The plugin name downloads the uploaded artifact;
        Use <strong>Open</strong> to review it.
      </p>

      <div className="toolbar">
        <Link href="/admin/submissions">All</Link>
        {STATUSES.map((value) => (
          <Link key={value} href={`/admin/submissions?status=${value}`}>
            {value.replace('_', ' ')}
          </Link>
        ))}
      </div>

      {result.items.length === 0 ? (
        <Empty>No submissions in this state.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Plugin</th>
              <th>Version</th>
              <th>Submitter</th>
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
                  {/*
                    A plain anchor, not `next/link`: clicking the name downloads
                    the uploaded artifact, and a client-side navigation would
                    replace the queue with a ZIP that never arrives. The route
                    answers with `Content-Disposition: attachment`, so the page
                    underneath stays exactly where it was.
                  */}
                  <a
                    href={`/admin/submissions/${submission.id}/artifact`}
                    title={`Download ${submission.pluginName ?? 'the artifact'} ${submission.version}`}
                  >
                    {submission.pluginName ?? '(new identity)'}
                  </a>
                </td>
                <td className="mono">{submission.version}</td>
                <td>{submission.submitter}</td>
                <td>
                  <StatusBadge status={submission.status} />
                </td>
                <td>{new Date(submission.submittedAt).toISOString().replace('T', ' ').slice(0, 16)}</td>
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
