import { z } from 'zod';
import { pool, withTx } from '../../core/db.js';
import type { Viewer } from '../../core/dto.js';
import { AppError } from '../../core/errors.js';
import { parseIncidentId } from '../incidents/service.js';

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const MAX_PHOTOS_PER_INCIDENT = 3;

const CLOSED_STATUSES = ['verified_closed', 'closed_unverified'];

export interface AttachmentMeta {
  id: string;
  mime: string;
  size: number;
  createdAt: string;
}

export interface AttachmentFile {
  mime: string;
  data: Buffer;
}

/**
 * Detect the image type from the first bytes only. Never trust the client
 * filename or Content-Type. Returns null for anything that is not
 * JPEG, PNG or WebP.
 */
export function detectImageMime(data: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length >= png.length && png.every((byte, i) => data[i] === byte)) {
    return 'image/png';
  }
  if (
    data.length >= 12 &&
    data.toString('ascii', 0, 4) === 'RIFF' &&
    data.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/** Malformed or unknown ids look the same to the caller: 404. */
function parseAttachmentId(raw: unknown): string {
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'Photo not found.');
  return parsed.data;
}

/**
 * Full-detail access: staff, the reporter, or a supporter. Everyone else
 * gets 404 so they cannot learn that the incident or photo exists.
 */
async function canSeeIncident(
  query: (text: string, values: unknown[]) => Promise<{ rowCount: number | null }>,
  user: Viewer,
  incidentId: string,
): Promise<void> {
  const staff = user.role === 'warden' || user.role === 'admin';
  const { rowCount } = await query(
    `select 1 from incidents i
     where i.id = $1
       and ($2::boolean
            or i.created_by = $3
            or exists (select 1 from incident_supporters s
                       where s.incident_id = i.id and s.user_id = $3))`,
    [incidentId, staff, user.id],
  );
  if ((rowCount ?? 0) === 0) throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

/** GET /api/attachments/incidents/:id — metadata only, no bytes. */
export async function listAttachments(options: {
  rawIncidentId: unknown;
  user: Viewer;
}): Promise<AttachmentMeta[]> {
  const incidentId = parseIncidentId(options.rawIncidentId);
  const q = (text: string, values: unknown[]) => pool.query(text, values);
  await canSeeIncident(q, options.user, incidentId);

  const { rows } = await pool.query<{
    id: string;
    mime: string;
    size: number;
    created_at: Date;
  }>(
    `select id, mime, size, created_at from attachments
     where incident_id = $1
     order by created_at asc, id asc`,
    [incidentId],
  );
  return rows.map((row) => ({
    id: row.id,
    mime: row.mime,
    size: row.size,
    createdAt: iso(row.created_at),
  }));
}

/**
 * POST /api/attachments/incidents/:id — residents with full detail (reporter
 * or supporter). Staff can only view. Max 3 photos per incident; the incident
 * row is locked so parallel uploads cannot go over the limit.
 */
export async function uploadAttachment(options: {
  rawIncidentId: unknown;
  user: Viewer;
  data: Buffer;
}): Promise<AttachmentMeta> {
  if (options.user.role !== 'resident') {
    throw new AppError(403, 'FORBIDDEN', 'Only residents can add photos.');
  }
  const incidentId = parseIncidentId(options.rawIncidentId);

  const data = options.data;
  if (!data || data.length === 0) {
    throw new AppError(422, 'VALIDATION', 'photo: a photo file is required.');
  }
  if (data.length > MAX_PHOTO_BYTES) {
    throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Photo is too large. Max 2 MB.');
  }
  const mime = detectImageMime(data);
  if (!mime) {
    throw new AppError(422, 'VALIDATION', 'Only JPEG, PNG or WebP photos are allowed.');
  }

  const meta = await withTx(async (client) => {
    const found = await client.query<{ created_by: string; status: string }>(
      'select created_by, status from incidents where id = $1 for update',
      [incidentId],
    );
    const incident = found.rows[0];
    if (!incident) throw new AppError(404, 'NOT_FOUND', 'Incident not found.');

    if (incident.created_by !== options.user.id) {
      const supporter = await client.query(
        'select 1 from incident_supporters where incident_id = $1 and user_id = $2',
        [incidentId, options.user.id],
      );
      if ((supporter.rowCount ?? 0) === 0) {
        throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
      }
    }

    if (CLOSED_STATUSES.includes(incident.status)) {
      throw new AppError(409, 'BAD_STATE', 'This incident is closed. It cannot get new photos.');
    }

    const counted = await client.query<{ count: number }>(
      'select count(*)::int as count from attachments where incident_id = $1',
      [incidentId],
    );
    if ((counted.rows[0]?.count ?? 0) >= MAX_PHOTOS_PER_INCIDENT) {
      throw new AppError(409, 'BAD_STATE', 'An incident can have at most 3 photos.');
    }

    const inserted = await client.query<{
      id: string;
      mime: string;
      size: number;
      created_at: Date;
    }>(
      `insert into attachments (incident_id, uploader_id, mime, size, data)
       values ($1, $2, $3, $4, $5)
       returning id, mime, size, created_at`,
      [incidentId, options.user.id, mime, data.length, data],
    );
    const row = inserted.rows[0];
    if (!row) throw new AppError(500, 'INTERNAL', 'Could not save the photo.');
    return { id: row.id, mime: row.mime, size: row.size, createdAt: iso(row.created_at) };
  });

  return meta;
}

/** GET /api/attachments/:id — photo bytes after a full-detail visibility check. */
export async function getAttachment(options: {
  rawAttachmentId: unknown;
  user: Viewer;
}): Promise<AttachmentFile> {
  const attachmentId = parseAttachmentId(options.rawAttachmentId);
  const staff = options.user.role === 'warden' || options.user.role === 'admin';
  const { rows } = await pool.query<{ mime: string; data: Buffer }>(
    `select a.mime, a.data from attachments a
     join incidents i on i.id = a.incident_id
     where a.id = $1
       and ($2::boolean
            or i.created_by = $3
            or exists (select 1 from incident_supporters s
                       where s.incident_id = i.id and s.user_id = $3))`,
    [attachmentId, staff, options.user.id],
  );
  const row = rows[0];
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Photo not found.');
  return { mime: row.mime, data: row.data };
}
