/**
 * Wire ↔ persisted status mapping.
 *
 * The database spells lifecycle states in upper case (they are enum values), the
 * API speaks lower case (it is a JSON contract). One module owns the crossing so
 * a new state cannot be added on one side only.
 */
import type { SubmissionStatus } from '@/contracts'
import type { SubmissionRecord, VersionStatus } from './types'

export const persistedSubmissionStatus = (wire: SubmissionStatus): SubmissionRecord['status'] => {
  switch (wire) {
    case 'under_review':
      return 'UNDER_REVIEW'
    case 'approved':
      return 'APPROVED'
    case 'rejected':
      return 'REJECTED'
    case 'withdrawn':
      return 'WITHDRAWN'
    case 'submitted':
    default:
      return 'SUBMITTED'
  }
}

export const wireSubmissionStatus = (persisted: SubmissionRecord['status']): SubmissionStatus => {
  switch (persisted) {
    case 'UNDER_REVIEW':
      return 'under_review'
    case 'APPROVED':
      return 'approved'
    case 'REJECTED':
      return 'rejected'
    case 'WITHDRAWN':
      return 'withdrawn'
    case 'SUBMITTED':
    default:
      return 'submitted'
  }
}

/** States a version may be withdrawn from; anything else is a no-op refusal. */
export const WITHDRAWABLE_VERSION_STATES: readonly VersionStatus[] = ['PENDING', 'APPROVED', 'REJECTED']
