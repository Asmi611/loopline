import type { IncidentDTO, Role, Status } from '../../../../shared/contract';
import { ApiError } from '../../lib/api';

export type DuePreset = '4h' | '24h' | '3d' | 'custom';

export const STATUS_OPTIONS: readonly { value: Status; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'acknowledged', label: 'Acknowledged' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'waiting', label: 'Waiting for a part' },
  { value: 'awaiting_confirmation', label: 'Awaiting confirmation' },
  { value: 'reopened', label: 'Reopened' },
  { value: 'verified_closed', label: 'Verified closed' },
  { value: 'closed_unverified', label: 'Closed unverified' },
];

export const CATEGORY_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'plumbing', label: 'Plumbing' },
  { value: 'electrical', label: 'Electrical' },
  { value: 'internet', label: 'Internet' },
  { value: 'cleanliness', label: 'Cleanliness' },
  { value: 'furniture', label: 'Furniture' },
  { value: 'food', label: 'Food' },
  { value: 'safety', label: 'Safety' },
  { value: 'other', label: 'Other' },
];

export const DUE_PRESETS: readonly { value: DuePreset; label: string }[] = [
  { value: '4h', label: '4h' },
  { value: '24h', label: '24h' },
  { value: '3d', label: '3 days' },
  { value: 'custom', label: 'Custom' },
];

const STATUS_MAP: Record<string, string> = Object.fromEntries(
  STATUS_OPTIONS.map((item) => [item.value, item.label]),
);

const CATEGORY_MAP: Record<string, string> = Object.fromEntries(
  CATEGORY_OPTIONS.map((item) => [item.value, item.label]),
);

const ACK_STATUSES: readonly Status[] = ['open', 'reopened'];
const ASSIGN_STATUSES: readonly Status[] = [
  'open',
  'acknowledged',
  'reopened',
  'assigned',
  'in_progress',
  'waiting',
];
const START_STATUSES: readonly Status[] = ['assigned', 'waiting'];
const NEED_PART_STATUSES: readonly Status[] = ['assigned', 'in_progress'];
const DONE_STATUSES: readonly Status[] = ['assigned', 'in_progress', 'waiting'];
const HIDE_LINK_STATUSES: readonly Status[] = [
  'awaiting_confirmation',
  'verified_closed',
  'closed_unverified',
];

const SEVERITY_MAP: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  severe: 'Severe',
};

export type PrimaryStaffAction = 'acknowledge' | 'assign' | 'start' | 'done' | null;

export function statusLabel(status: Status): string {
  return STATUS_MAP[status] ?? status;
}

export function categoryLabel(category: string): string {
  return CATEGORY_MAP[category] ?? category;
}

export function severityLabel(severity: string): string {
  return SEVERITY_MAP[severity] ?? severity;
}

export function shouldShowIssuedLink(status: Status): boolean {
  return !HIDE_LINK_STATUSES.includes(status);
}

export function primaryStaffAction(status: Status): PrimaryStaffAction {
  if (status === 'open' || status === 'reopened') return 'acknowledge';
  if (status === 'acknowledged') return 'assign';
  if (status === 'assigned' || status === 'waiting') return 'start';
  if (status === 'in_progress') return 'done';
  return null;
}

export function canUseStaffActions(role: Role | null): role is 'warden' | 'admin' {
  return role === 'warden' || role === 'admin';
}

export function legalActions(role: Role | null, status: Status) {
  const isStaff = canUseStaffActions(role);
  const isWarden = role === 'warden';
  return {
    acknowledge: isStaff && ACK_STATUSES.includes(status),
    assign: isStaff && ASSIGN_STATUSES.includes(status),
    start: isWarden && START_STATUSES.includes(status),
    needPart: isWarden && NEED_PART_STATUSES.includes(status),
    done: isWarden && DONE_STATUSES.includes(status),
  };
}

const PRESET_HOURS: Record<Exclude<DuePreset, 'custom'>, number> = {
  '4h': 4,
  '24h': 24,
  '3d': 72,
};

export function resolveDueAtIso(
  preset: DuePreset,
  customLocal: string,
  nowMs: number = Date.now(),
): { iso: string } | { error: string } {
  if (preset !== 'custom') {
    const due = new Date(nowMs + PRESET_HOURS[preset] * 60 * 60 * 1000);
    return { iso: due.toISOString() };
  }
  const trimmed = customLocal.trim();
  if (!trimmed) {
    return { error: 'Pick a due date and time.' };
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return { error: 'Enter a valid due date and time.' };
  }
  if (parsed.getTime() <= nowMs) {
    return { error: 'Due time must be in the future.' };
  }
  return { iso: parsed.toISOString() };
}

export function resolveDateIso(localValue: string, label: string): { iso: string } | { error: string } {
  const trimmed = localValue.trim();
  if (!trimmed) {
    return { error: `Pick a ${label}.` };
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return { error: `Enter a valid ${label}.` };
  }
  return { iso: parsed.toISOString() };
}

const KOLKATA_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

export function formatKolkata(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${KOLKATA_FMT.format(date)} IST`;
}

export function formatAgeHours(ageHours: number): string {
  if (!Number.isFinite(ageHours) || ageHours < 0) return '—';
  const mins = Math.floor(ageHours * 60);
  if (mins < 1) return '<1 min';
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(ageHours);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} d`;
}

export function locationLabel(incident: IncidentDTO): string {
  if (incident.locationText) return incident.locationText;
  if (incident.messName) return incident.messName;
  if (incident.locationId) return 'Location on record';
  return '—';
}

export function buildWhatsAppUrl(code: number, workerUrl: string, dueAtIso: string | null): string {
  const duePart = dueAtIso ? ` Due: ${formatKolkata(dueAtIso)}.` : '';
  const text = `Loopline ticket #${code}.${duePart} Update status here (no app needed): ${workerUrl}`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function staffErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Sign in first, then try again.';
    if (err.status === 403) return 'Your account cannot perform this action.';
    return err.message;
  }
  return fallback;
}
