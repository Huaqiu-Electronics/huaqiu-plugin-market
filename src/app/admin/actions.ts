/**
 * Server actions for the admin portal.
 *
 * The portal calls the same services the API calls. That is deliberate: a
 * decision taken in the browser and a decision taken through
 * `POST /api/v1/admin/...` must produce the identical transaction, review row and
 * audit row, or the audit trail stops being trustworthy (spec §6, §9).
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

const describe = (error: unknown): ActionState => ({
  ok: false,
  message:
    error instanceof AppError
      ? error.message
      : 'The action failed. Check the server logs for details.',
})

export async function approveSubmission(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const parsed = approveSchema.safeParse({
    ...(String(formData.get('comment') ?? '').trim() === ''
      ? {}
      : { comment: String(formData.get('comment')) }),
  })
  const actor = await currentActor()
  try {
    if (!parsed.success) throw new AppError('invalid_input', 'the review comment is too long')
    await getServices().review.approve(id, parsed.data, actor)
  } catch (error) {
    const state = describe(error)
    redirect(`/admin/submissions/${encodeURIComponent(id)}?error=${encodeURIComponent(state.message)}`)
  }
  revalidatePath('/admin/submissions')
  revalidatePath(`/admin/submissions/${id}`)
  revalidatePath('/plugins')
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
    const state = describe(error)
    redirect(`/admin/submissions/${encodeURIComponent(id)}?error=${encodeURIComponent(state.message)}`)
  }
  revalidatePath('/admin/submissions')
  revalidatePath(`/admin/submissions/${id}`)
  redirect(`/admin/submissions/${encodeURIComponent(id)}?ok=rejected`)
}

export async function withdrawPluginByName(formData: FormData): Promise<void> {
  const name = String(formData.get('name') ?? '')
  const parsed = withdrawSchema.safeParse({
    ...(String(formData.get('reason') ?? '').trim() === ''
      ? {}
      : { reason: String(formData.get('reason')) }),
  })
  const actor = await currentActor()
  try {
    if (!parsed.success) throw new AppError('invalid_input', 'the reason is too long')
    await getServices().review.withdrawPlugin(name, parsed.data, actor)
  } catch (error) {
    const state = describe(error)
    redirect(`/admin/plugins?error=${encodeURIComponent(state.message)}`)
  }
  revalidatePath('/admin/plugins')
  revalidatePath('/plugins')
  redirect('/admin/plugins?ok=withdrawn')
}
