import type { IncidentDTO, Status } from '../../../shared/contract.js';
import { pool } from './db.js';

export interface Viewer {
  id: string;
  role: 'resident' | 'warden' | 'admin';
}

/** Row shape needed to build a DTO (incidents joined with names and counts). */
export interface IncidentViewRow {
  id: string;
  code: number;
  category: string;
  severity: string;
  description: string;
  location_id: string | null;
  block: string | null;
  floor: string | null;
  room: string | null;
  mess_id: string | null;
  mess_name: string | null;
  meal: string | null;
  status: Status;
  version: number;
  due_at: Date | string | null;
  review_at: Date | string | null;
  occurred_at: Date | string;
  created_at: Date | string;
  created_by: string;
  owner_name: string | null;
  worker_name: string | null;
  reporter_name: string | null;
  supporter_count: number | string | null;
  is_supporter?: boolean;
  reopen_count: number;
  flagged: boolean;
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

function locationText(row: IncidentViewRow, showRoom: boolean): string | null {
  const parts = [row.block, row.floor ? `Floor ${row.floor}` : null, showRoom ? row.room : null];
  const text = parts.filter((p): p is string => Boolean(p)).join(', ');
  return text.length > 0 ? text : null;
}

/**
 * Full detail is visible to wardens, admins, the reporter and supporters only.
 * Everyone else gets a summary with no room, description or owner names.
 */
export async function canView(viewer: Viewer | null, incidentId: string): Promise<boolean> {
  if (!viewer) return false;
  if (viewer.role === 'warden' || viewer.role === 'admin') return true;
  const { rowCount } = await pool.query(
    `select 1 from incidents i
     where i.id = $1
       and (i.created_by = $2
            or exists (select 1 from incident_supporters s
                       where s.incident_id = i.id and s.user_id = $2))`,
    [incidentId, viewer.id],
  );
  return (rowCount ?? 0) > 0;
}

export function toIncidentDTO(row: IncidentViewRow, viewer: Viewer | null): IncidentDTO {
  const isReporter = viewer !== null && viewer.id === row.created_by;
  const isSupporter = row.is_supporter === true;
  const staff = viewer !== null && (viewer.role === 'warden' || viewer.role === 'admin');
  const fullDetail = staff || isReporter || isSupporter;

  return {
    id: row.id,
    code: row.code,
    category: row.category,
    severity: row.severity,
    description: fullDetail ? row.description : '',
    locationId: row.location_id,
    locationText: locationText(row, fullDetail),
    messId: row.mess_id,
    messName: row.mess_name,
    meal: row.meal,
    status: row.status,
    version: row.version,
    dueAt: iso(row.due_at),
    reviewAt: iso(row.review_at),
    occurredAt: iso(row.occurred_at) ?? '',
    createdAt: iso(row.created_at) ?? '',
    ownerName: fullDetail ? row.owner_name : null,
    workerName: fullDetail ? row.worker_name : null,
    // Reporter identity is never shown to other residents.
    reporterName: staff || isReporter ? row.reporter_name : null,
    supporterCount: Number(row.supporter_count ?? 0),
    isReporter,
    isSupporter,
    reopenCount: row.reopen_count,
    flagged: row.flagged,
  };
}
