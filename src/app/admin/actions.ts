/**
 * Server actions for the admin portal.
 *
 * The portal calls the same services the API calls. That is deliberate: a
 * decision taken in the browser and a decision taken through
 * `POST /api/v1/admin/...` must produce the identical transaction, review row and
 * audit row, or the audit trail stops being trustworthy.
 */
'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { approveSchema, rejectSchema, withdrawSchema } from '@/contracts'
import { currentActor } from '@/lib/admin-session'
import { getServices } from '@/lib/container'
import { AppError } from '@/lib/errors'

export interface ActionState {
  readonly ok: boolean
  readonly message: string
}

const messageOf = (error: unknown): string =>
  error instanceof AppError ? error.message : 'The action failed. Check the server logs for details.'

export async function approveSubmission(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const comment = String(formData.get('comment') ?? '').trim()
  const parsed = approveSchema.safeParse(comment === '' ? {} : { comment })
  const actor = await currentActor()
  try {
    if (!parsed.success) throw new AppError('invalid_input', 'the review comment is too long')
    await getServices().review.approve(id, parsed.data, actor)
  } catch (error) {
    redirect(`/admin/submissions/${encodeURIComponent(id)}?error=${encodeURIComponent(messageOf(error))}`)
  }
  revalidatePath('/admin/submissions')
  revalidatePath(`/admin/submissions/${id}`)
  revalidatePath('/artifacts')
  redirect(`/admin/submissions/${encodeURIComponent(id)}?ok=approved`)
}

export async function rejectSubmission(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const reason = String(formData.get('reason') ?? '').trim()
  const actor = await currentActor()
  try {
    const parsed = rejectSchema.safeParse({ reason })
    if (!parsed.success) throw new AppError('invalid_input', 'a rejection needs a reason of at least 3 characters')
    await getServices().review.reject(id, parsed.data, actor)
  } catch (error) {
    redirect(`/admin/submissions/${encodeURIComponent(id)}?error=${encodeURIComponent(messageOf(error))}`)
  }
  revalidatePath('/admin/submissions')
  revalidatePath(`/admin/submissions/${id}`)
  redirect(`/admin/submissions/${encodeURIComponent(id)}?ok=rejected`)
}

export async function withdrawArtifactAction(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const submission = String(formData.get('submission') ?? '')
  const reason = String(formData.get('reason') ?? '').trim()
  const parsed = withdrawSchema.safeParse(reason === '' ? {} : { reason })
  const actor = await currentActor()
  try {
    if (!parsed.success) throw new AppError('invalid_input', 'the reason is too long')
    await getServices().review.withdrawArtifact(id, parsed.data, actor)
  } catch (error) {
    redirect(`/admin/submissions/${encodeURIComponent(submission)}?error=${encodeURIComponent(messageOf(error))}`)
  }
  revalidatePath('/admin/submissions')
  revalidatePath(`/admin/submissions/${submission}`)
  revalidatePath('/artifacts')
  redirect(`/admin/submissions/${encodeURIComponent(submission)}?ok=artifact-withdrawn`)
}

export async function withdrawVersionAction(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const version = String(formData.get('version') ?? '')
  const submission = String(formData.get('submission') ?? '')
  const reason = String(formData.get('reason') ?? '').trim()
  const parsed = withdrawSchema.safeParse(reason === '' ? {} : { reason })
  const actor = await currentActor()
  try {
    if (!parsed.success) throw new AppError('invalid_input', 'the reason is too long')
    await getServices().review.withdrawArtifactVersion(id, version, parsed.data, actor)
  } catch (error) {
    redirect(`/admin/submissions/${encodeURIComponent(submission)}?error=${encodeURIComponent(messageOf(error))}`)
  }
  revalidatePath('/admin/submissions')
  revalidatePath(`/admin/submissions/${submission}`)
  revalidatePath('/artifacts')
  redirect(`/admin/submissions/${encodeURIComponent(submission)}?ok=version-withdrawn`)
}

export async function releaseReservationAction(formData: FormData): Promise<void> {
  const type = String(formData.get('type') ?? '')
  const name = String(formData.get('name') ?? '')
  const submission = String(formData.get('submission') ?? '')
  const actor = await currentActor()
  try {
    if (type !== 'plugin' && type !== 'skill') throw new AppError('invalid_input', 'the artifact type is not valid')
    await getServices().review.releaseReservation(type, name, actor)
  } catch (error) {
    redirect(`/admin/submissions/${encodeURIComponent(submission)}?error=${encodeURIComponent(messageOf(error))}`)
  }
  revalidatePath('/admin/submissions')
  redirect(`/admin/submissions?ok=reservation-released`)
}
