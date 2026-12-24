import Link from 'next/link'
import { notFound } from 'next/navigation'
import { currentActor } from '@/lib/admin-session'
import { getServices } from '@/lib/container'
import { AppError } from '@/lib/errors'
import { isReviewer } from '@/modules/identity/service'
import { Empty, StatusBadge, formatTimestamp } from '@/app/(marketplace)/ui'
import {
  approveSubmission,
  rejectSubmission,
  releaseReservationAction,
  withdrawArtifactAction,
  withdrawVersionAction,
} from '../../actions'

export const dynamic = 'force-dynamic'

/** Submission detail: artifact facts, decision forms, review history. */
export default async function AdminSubmissionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<React.ReactElement> {
  const actor = await currentActor()
  if (!isReviewer(actor)) return <Empty>Sign in as a reviewer to use this page.</Empty>

  const { id } = await params
  const services = getServices()
  const submission = await services.review.getSubmission(id, actor).catch((error: unknown) => {
    if (error instanceof AppError && error.code === 'not_found') notFound()
    throw error
  })
  const artifactRecord = await services.repository.getArtifactByTypeName(submission.type, submission.name)
  const query = await searchParams
  const error = typeof query.error === 'string' ? query.error : undefined
  const ok = typeof query.ok === 'string' ? query.ok : undefined
  const decidable = submission.status === 'submitted' || submission.status === 'under_review'

  return (
    <>
      <p className="muted">
        <Link href="/admin/submissions">← Submission queue</Link>
      </p>
      <h1>
        {submission.displayName} <span className="badge">{submission.type}</span>{' '}
        <span className="mono">{submission.version}</span>
      </h1>
      <p>
        <StatusBadge status={submission.status} /> · {submission.name} · submitted{' '}
        {formatTimestamp(submission.submittedAt)}
      </p>

      {error === undefined ? null : <div className="callout callout--warning">{error}</div>}
      {ok === undefined ? null : <div className="callout">Recorded: {ok}.</div>}

      <div className="panel">
        <div className="panel__title">Artifact</div>
        <dl className="kv">
          <dt>Upload</dt>
          <dd className="mono">{submission.uploadId}</dd>
          <dt>SHA-512</dt>
          <dd className="mono">{submission.artifact.sha512}</dd>
          <dt>Size</dt>
          <dd>{submission.artifact.size} bytes</dd>
          <dt>Category</dt>
          <dd>{submission.categoryId}</dd>
          <dt>License</dt>
          <dd>{submission.licenseName ?? submission.license}</dd>
          <dt>Short description</dt>
          <dd>{submission.shortDescription}</dd>
          <dt>Long description</dt>
          <dd>{submission.longDescription ?? '—'}</dd>
          <dt>Release notes</dt>
          <dd>{submission.releaseNotes ?? '—'}</dd>
        </dl>
        <p className="muted">
          The digest above was recomputed from the artifact bytes during verification; the client&apos;s
          claim was only compared against it.
        </p>
        <p style={{ marginBottom: 0 }}>
          {/* Plain anchor: the route answers with an attachment, so the reviewer
              stays on this page instead of navigating into a ZIP. */}
          <a href={`/admin/submissions/${submission.id}/artifact`}>Download artifact</a>
        </p>
      </div>

      {decidable ? (
        <div className="row">
          <form className="panel" action={approveSubmission} style={{ flex: 1 }}>
            <input type="hidden" name="id" value={submission.id} />
            <div className="panel__title">Approve and publish</div>
            <textarea name="comment" placeholder="Optional reviewer comment" maxLength={4000} />
            <div className="toolbar" style={{ marginTop: 10, marginBottom: 0 }}>
              <button type="submit">Approve</button>
            </div>
          </form>
          <form className="panel" action={rejectSubmission} style={{ flex: 1 }}>
            <input type="hidden" name="id" value={submission.id} />
            <div className="panel__title">Reject</div>
            <textarea
              name="reason"
              required
              minLength={3}
              maxLength={4000}
              placeholder="What must change before this can be published?"
            />
            <div className="toolbar" style={{ marginTop: 10, marginBottom: 0 }}>
              <button type="submit" className="danger">
                Reject
              </button>
            </div>
          </form>
        </div>
      ) : (
        <div className="callout">This submission is settled; its review history is below.</div>
      )}

      {artifactRecord === null ? null : (
        <div className="panel">
          <div className="panel__title">Administrative actions</div>
          {artifactRecord.status === 'withdrawn' ? (
            <p className="muted" style={{ marginBottom: 0 }}>
              Artifact is withdrawn.
            </p>
          ) : (
            <>
              <form action={withdrawArtifactAction} className="toolbar" style={{ marginBottom: 8 }}>
                <input type="hidden" name="id" value={artifactRecord.id} />
                <input type="hidden" name="submission" value={submission.id} />
                <input name="reason" placeholder="Withdrawal reason (optional)" maxLength={4000} />
                <button type="submit" className="danger">
                  Withdraw artifact
                </button>
              </form>
              {submission.status === 'withdrawn' ? (
                <p className="muted" style={{ marginBottom: 0 }}>
                  Version {submission.version} is withdrawn.
                </p>
              ) : submission.publishedAt === null && submission.status !== 'approved' ? (
                <form action={releaseReservationAction} className="toolbar" style={{ marginBottom: 0 }}>
                  <input type="hidden" name="type" value={artifactRecord.type} />
                  <input type="hidden" name="name" value={artifactRecord.name} />
                  <input type="hidden" name="submission" value={submission.id} />
                  <button type="submit">Release name reservation</button>
                  <span className="muted">Only possible while no version was ever published.</span>
                </form>
              ) : (
                <form action={withdrawVersionAction} className="toolbar" style={{ marginBottom: 0 }}>
                  <input type="hidden" name="id" value={artifactRecord.id} />
                  <input type="hidden" name="version" value={submission.version} />
                  <input type="hidden" name="submission" value={submission.id} />
                  <input name="reason" placeholder="Withdrawal reason (optional)" maxLength={4000} />
                  <button type="submit" className="danger">
                    Withdraw version {submission.version}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      )}

      <h2>Review history</h2>
      {submission.reviews.length === 0 ? (
        <Empty>No decision recorded yet.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Decision</th>
              <th>Reviewer</th>
              <th>Comment</th>
              <th>When</th>
            </tr>
          </thead>
          <tbody>
            {submission.reviews.map((review, index) => (
              <tr key={`${review.createdAt}-${index}`}>
                <td>{review.decision}</td>
                <td>{review.reviewer ?? '—'}</td>
                <td>{review.comment ?? '—'}</td>
                <td>{formatTimestamp(review.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
