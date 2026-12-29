import type { Status } from '../../../../shared/contract';

/** Visual progress steps. This file only maps status to a display position. */

export const PROGRESS_STEPS = ['Reported', 'Assigned', 'In progress', 'Done', 'Verified'] as const;

const STEP_INDEX: Record<Status, number> = {
  open: 0,
  acknowledged: 0,
  reopened: 0,
  assigned: 1,
  in_progress: 2,
  waiting: 2,
  awaiting_confirmation: 3,
  closed_unverified: 3,
  verified_closed: 4,
};

/** Index of the reached step, from 0 (Reported) to 4 (Verified). */
export function progressStep(status: Status): number {
  return STEP_INDEX[status] ?? 0;
}

const PROGRESS_NOTES: Record<Status, string> = {
  open: 'Reported. No one has picked this up yet.',
  acknowledged: 'Acknowledged by a warden. No worker is assigned yet.',
  reopened: 'Reopened. The fix was rejected, and a worker must be assigned again.',
  assigned: 'Assigned to a worker.',
  in_progress: 'Work is in progress.',
  waiting: 'Work is paused at In progress. The worker is waiting for a part.',
  awaiting_confirmation: 'Done is reached. Waiting for the resident to confirm the fix.',
  closed_unverified:
    'Closed without confirmation. Done was reached, but Verified was not. The reporter can reopen it within 7 days.',
  verified_closed: 'The resident confirmed the fix. Closed and verified.',
};

export function progressNote(status: Status): string {
  return PROGRESS_NOTES[status] ?? '';
}

/** Only a confirmed close shows the Verified stamp. */
export function isVerified(status: Status): boolean {
  return status === 'verified_closed';
}
