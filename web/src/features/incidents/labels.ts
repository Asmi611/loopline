import type { IncidentDTO, Status } from '../../../../shared/contract';
import { ApiError } from '../../lib/api';

/**
 * Plain words for the web pages. Times are shown in Asia/Kolkata.
 */

export const STATUS_LABELS: Record<Status, string> = {
  open: 'Open — no one has picked it up yet',
  acknowledged: 'Acknowledged',
  assigned: 'Assigned to a worker',
  in_progress: 'Work in progress',
  waiting: 'Waiting for a part',
  awaiting_confirmation: 'Fixed — waiting for your confirmation',
  verified_closed: 'Closed and verified',
  closed_unverified: 'Closed without confirmation',
  reopened: 'Reopened — the fix was rejected',
};

/** Short names, for a timeline line like "Assigned: Open → Assigned". */
export const STATUS_SHORT: Record<Status, string> = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  assigned: 'Assigned',
  in_progress: 'In progress',
  waiting: 'Waiting for a part',
  awaiting_confirmation: 'Awaiting confirmation',
  verified_closed: 'Verified closed',
  closed_unverified: 'Closed unverified',
  reopened: 'Reopened',
};

export const STATUS_NEXT_STEP: Record<Status, string> = {
  open: 'A warden must acknowledge the report.',
  acknowledged: 'A warden must assign a worker and a due time.',
  assigned: 'The worker must start the work.',
  in_progress: 'The worker finishes the work and marks it done.',
  waiting: 'The worker is waiting for a part. Work resumes when it arrives.',
  awaiting_confirmation: 'Check the fix. Confirm it if it is fixed, or reopen it if not.',
  verified_closed: 'Nothing more to do. You confirmed the fix.',
  closed_unverified:
    'Nothing more to do. The reporter can reopen it within 7 days of the closure.',
  reopened: 'A warden must assign a worker again.',
};

export const CATEGORY_LABELS: Record<string, string> = {
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  internet: 'Internet',
  cleanliness: 'Cleanliness',
  furniture: 'Furniture',
  food: 'Food',
  safety: 'Safety',
  other: 'Other',
};

export const ACTION_LABELS: Record<string, string> = {
  acknowledge: 'Acknowledged',
  assign: 'Assigned',
  start: 'Work started',
  need_part: 'Waiting for a part',
  done: 'Marked done',
  confirm: 'Confirmed by the resident',
  reopen: 'Reopened by the resident',
  timeout: 'Closed after the confirmation time ran out',
  admin_close: 'Force closed by an admin',
  created: 'Reported',
};

export const MEAL_LABELS: Record<string, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  snacks: 'Snacks',
  dinner: 'Dinner',
};

/** Closed states: no due time is late, and no override is needed. */
export const CLOSED_STATUSES: Status[] = ['verified_closed', 'closed_unverified'];

export function isClosed(status: Status): boolean {
  return CLOSED_STATUSES.includes(status);
}

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function mealLabel(meal: string): string {
  return MEAL_LABELS[meal] ?? meal;
}

/** Display only: "low" → "Low". The stored value is not changed. */
export function severityLabel(severity: string): string {
  if (!severity) return severity;
  return severity.charAt(0).toUpperCase() + severity.slice(1);
}

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

export function statusLabel(status: Status): string {
  return STATUS_LABELS[status] ?? status;
}

export function statusShort(status: string): string {
  return STATUS_SHORT[status as Status] ?? status;
}

const STATUS_CLASSES: Record<Status, string> = {
  open: 'badge status-open',
  acknowledged: 'badge status-acknowledged',
  assigned: 'badge status-assigned',
  in_progress: 'badge status-in_progress',
  waiting: 'badge status-waiting',
  awaiting_confirmation: 'badge status-awaiting_confirmation',
  verified_closed: 'badge status-verified_closed',
  closed_unverified: 'badge status-closed_unverified',
  reopened: 'badge status-reopened',
};

/** Visual badge class for a status. Colors live in styles.css. */
export function statusClass(status: Status): string {
  return STATUS_CLASSES[status] ?? 'badge';
}

export function nextStep(status: Status): string {
  return STATUS_NEXT_STEP[status] ?? 'No next step is recorded for this status.';
}

const KOLKATA = 'Asia/Kolkata';

const DATE_TIME = new Intl.DateTimeFormat('en-IN', {
  timeZone: KOLKATA,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

const DATE_ONLY = new Intl.DateTimeFormat('en-IN', {
  timeZone: KOLKATA,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** "28 Dec 2026, 9:15 pm IST" — or "—" for a missing value. */
export function formatKolkata(iso: string | null | undefined): string {
  if (!iso) return '—';
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return '—';
  return `${DATE_TIME.format(when)} IST`;
}

function formatKolkataDate(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return '—';
  return DATE_ONLY.format(when);
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** "just now", "12 min ago", "3 h ago", "2 d ago", then a date. */
export function ageText(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return 'unknown time';
  const when = Date.parse(iso);
  if (Number.isNaN(when)) return 'unknown time';

  const age = now - when;
  if (age < MINUTE_MS) return 'just now';
  if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)} min ago`;
  if (age < DAY_MS) return `${Math.floor(age / HOUR_MS)} h ago`;
  if (age < 7 * DAY_MS) return `${Math.floor(age / DAY_MS)} d ago`;
  return formatKolkataDate(iso);
}

/**
 * Late only while the resident can still act, or while work is expected.
 * Closed tickets and tickets waiting for the resident are never late.
 */
export function isOverdue(incident: IncidentDTO, now: number = Date.now()): boolean {
  if (!incident.dueAt) return false;
  if (isClosed(incident.status)) return false;
  if (incident.status === 'awaiting_confirmation') return false;
  const due = Date.parse(incident.dueAt);
  if (Number.isNaN(due)) return false;
  return due < now;
}

export function isEscalated(incident: IncidentDTO): boolean {
  return incident.reopenCount >= 2;
}

/** One message per failure kind. A network failure has status 0. */
export function requestErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Choose a user / log in, then tap Retry.';
    if (err.status === 403) return 'You do not have access to this page.';
    if (err.code === 'NETWORK_ERROR') {
      return 'Could not reach the server. Check the connection, then tap Retry.';
    }
    return err.message;
  }
  return fallback;
}

/** Location text for a card, when the server hides it. */
export function locationLabel(incident: IncidentDTO): string {
  if (incident.locationText) return incident.locationText;
  if (incident.messName) return incident.messName;
  if (incident.locationId) return 'Location on record';
  return 'No location given';
}
