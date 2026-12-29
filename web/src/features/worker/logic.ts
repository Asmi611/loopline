import type { Status } from '../../../../shared/contract';

export const INVALID_LINK_TEXT = 'This link no longer works. Ask the warden for a new one.';

export const NEED_PART_REASONS = [
  'Spare part not in stock',
  'Need special tool',
  'Waiting for vendor',
  'Need room access',
  'Other',
] as const;

const STATUS_LABELS: Record<Status, string> = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  assigned: 'Assigned',
  in_progress: 'In progress',
  waiting: 'Waiting for part',
  awaiting_confirmation: 'Done — waiting for resident to confirm',
  verified_closed: 'Confirmed closed',
  closed_unverified: 'Closed (unconfirmed)',
  reopened: 'Reopened',
};

const CATEGORY_LABELS: Record<string, string> = {
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  internet: 'Internet',
  cleanliness: 'Cleanliness',
  furniture: 'Furniture',
  food: 'Food',
  safety: 'Safety',
  other: 'Other',
};

const SEVERITY_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  severe: 'Severe',
};

export function workerStatusLabel(status: Status): string {
  return STATUS_LABELS[status] ?? status;
}

export function workerCategoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function workerSeverityLabel(severity: string): string {
  return SEVERITY_LABELS[severity] ?? severity;
}

export function legalWorkerActions(status: Status) {
  return {
    start: status === 'assigned' || status === 'waiting',
    needPart: status === 'assigned' || status === 'in_progress',
    done: status === 'assigned' || status === 'in_progress' || status === 'waiting',
  };
}

export function formatLocation(
  block: string | null,
  floor: string | null,
  room: string | null,
): string {
  const parts: string[] = [];
  if (block) parts.push(block);
  if (floor) parts.push(`Floor ${floor}`);
  if (room) parts.push(`Room ${room}`);
  return parts.length > 0 ? parts.join(' · ') : '—';
}

const KOLKATA_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

export function formatKolkata(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${KOLKATA_FMT.format(date)} IST`;
}

export function defaultReviewDate(nowMs: number = Date.now()): string {
  const d = new Date(nowMs + 24 * 60 * 60 * 1000);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function reviewDateToIso(dateStr: string): { iso: string } | { error: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    return { error: 'Pick a valid review date.' };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 10, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return { error: 'Pick a valid review date.' };
  }
  return { iso: date.toISOString() };
}

export function buildNeedPartReason(
  preset: string,
  note: string,
): { reason: string } | { error: string } {
  const trimmedNote = note.trim();
  if (!preset) {
    return { error: 'Pick a reason first.' };
  }
  if (preset === 'Other') {
    if (!trimmedNote) {
      return { error: 'Write a short reason.' };
    }
    if (trimmedNote.length > 1000) {
      return { error: 'Keep the reason under 1000 characters.' };
    }
    return { reason: trimmedNote };
  }
  const combined = trimmedNote ? `${preset} — ${trimmedNote}` : preset;
  if (combined.length > 1000) {
    return { error: 'Keep the note shorter (max 1000 characters).' };
  }
  return { reason: combined };
}
