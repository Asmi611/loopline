import { z } from 'zod';
import type { PoolClient } from 'pg';
import type { EventDTO, IncidentDTO } from '../../../../shared/contract.js';
import { pool, withTx } from '../../core/db.js';
import { canView, toIncidentDTO } from '../../core/dto.js';
import type { IncidentViewRow, Viewer } from '../../core/dto.js';
import { AppError } from '../../core/errors.js';
import { applyTransition } from '../../core/stateMachine.js';

const CATEGORIES = [
  'plumbing',
  'electrical',
  'internet',
  'cleanliness',
  'furniture',
  'food',
  'safety',
  'other',
] as const;

const SEVERITIES = ['low', 'medium', 'high', 'severe'] as const;
const MEALS = ['breakfast', 'lunch', 'snacks', 'dinner'] as const;

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * PostgreSQL text cannot store a NUL character (0x00). Without this check the
 * driver fails inside the transaction and the client sees a 500. Newlines and
 * tabs are normal text and stay allowed.
 */
export function hasNoNul(value: string): boolean {
  return !value.includes('\u0000');
}

const NO_NUL_MESSAGE = 'Use plain text. A NUL character is not allowed.';

/**
 * Request body for POST /api/incidents.
 * Unknown keys (status, ownerId, createdBy, version, ...) are stripped, never stored.
 */
export const createIncidentSchema = z
  .object({
    category: z.enum(CATEGORIES),
    severity: z.enum(SEVERITIES).optional(),
    description: z
      .string()
      .trim()
      .min(5, 'Describe the issue in at least 5 characters.')
      .max(1000, 'Keep the description under 1000 characters.')
      .refine(hasNoNul, NO_NUL_MESSAGE),
    locationId: z.uuid().nullish(),
    messId: z.uuid().nullish(),
    meal: z.enum(MEALS).nullish(),
    occurredAt: z.iso.datetime({ offset: true }).nullish(),
  })
  .superRefine((value, ctx) => {
    if (value.category === 'food') {
      if (!value.messId) {
        ctx.addIssue({ code: 'custom', path: ['messId'], message: 'Food reports need a messId.' });
      }
      if (!value.meal) {
        ctx.addIssue({ code: 'custom', path: ['meal'], message: 'Food reports need a meal.' });
      }
    }

    if (value.occurredAt) {
      const when = Date.parse(value.occurredAt);
      if (Number.isNaN(when)) {
        ctx.addIssue({ code: 'custom', path: ['occurredAt'], message: 'occurredAt is not a date.' });
        return;
      }
      if (when > Date.now()) {
        ctx.addIssue({
          code: 'custom',
          path: ['occurredAt'],
          message: 'occurredAt cannot be in the future.',
        });
      }
      if (when < Date.now() - SEVEN_DAYS_MS) {
        ctx.addIssue({
          code: 'custom',
          path: ['occurredAt'],
          message: 'occurredAt cannot be older than 7 days.',
        });
      }
    }
  });

export type CreateIncidentInput = z.infer<typeof createIncidentSchema>;

export interface CreateIncidentResult {
  created: boolean;
  dto: IncidentDTO;
}

/** Parse a body and return 422 VALIDATION on any problem. */
export function parseCreateBody(body: unknown): CreateIncidentInput {
  const parsed = createIncidentSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const message = first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'Invalid body.';
    throw new AppError(422, 'VALIDATION', message);
  }
  return parsed.data;
}

async function assertReferences(client: PoolClient, input: CreateIncidentInput): Promise<void> {
  if (input.locationId) {
    const found = await client.query('select 1 from locations where id = $1', [input.locationId]);
    if ((found.rowCount ?? 0) === 0) {
      throw new AppError(422, 'VALIDATION', 'locationId: no such location.');
    }
  }
  // Non-food reports store no mess, so only food needs a mess check.
  if (input.category === 'food' && input.messId) {
    const found = await client.query('select 1 from messes where id = $1', [input.messId]);
    if ((found.rowCount ?? 0) === 0) {
      throw new AppError(422, 'VALIDATION', 'messId: no such mess.');
    }
  }
}

const VIEW_QUERY = `
  select i.id, i.code, i.category, i.severity, i.description,
         i.location_id, l.block, l.floor, l.room,
         i.mess_id, m.name as mess_name, i.meal,
         i.status, i.version, i.due_at, i.review_at, i.occurred_at, i.created_at,
         i.created_by,
         o.name as owner_name,
         (select a.worker_name from assignments a
           where a.incident_id = i.id and a.revoked_at is null
           order by a.created_at desc limit 1) as worker_name,
         r.name as reporter_name,
         (select count(*) from incident_supporters s where s.incident_id = i.id) as supporter_count,
         exists (select 1 from incident_supporters s
                  where s.incident_id = i.id and s.user_id = $2) as is_supporter,
         i.reopen_count, i.flagged
  from incidents i
  left join locations l on l.id = i.location_id
  left join messes m on m.id = i.mess_id
  left join users o on o.id = i.owner_id
  left join users r on r.id = i.created_by
`;

async function loadDto(incidentId: string, viewer: Viewer): Promise<IncidentDTO> {
  // Read outside the write transaction: the row is committed by now.
  const { rows } = await pool.query<IncidentViewRow>(`${VIEW_QUERY} where i.id = $1`, [
    incidentId,
    viewer.id,
  ]);
  const row = rows[0];
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
  return toIncidentDTO(row, viewer);
}

/**
 * An unrelated resident gets the core summary, with extra fields hidden.
 * locationId is a room id in /api/meta, and the flag is staff-only information.
 */
function redactSummary(dto: IncidentDTO): IncidentDTO {
  return {
    ...dto,
    description: '',
    locationId: null,
    ownerName: null,
    workerName: null,
    reporterName: null,
    flagged: false,
  };
}

/** Unknown or malformed incident ids give 404, never 500. */
export function parseIncidentId(value: unknown): string {
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) {
    throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
  }
  return parsed.data;
}

/** Only ?mine=1 is supported by GET /api/incidents. */
export function parseMineQuery(query: unknown): true {
  const parsed = z.object({ mine: z.literal('1') }).safeParse(query);
  if (!parsed.success) {
    throw new AppError(422, 'VALIDATION', 'query.mine: only mine=1 is supported.');
  }
  return true;
}

export interface EventRow {
  id: string;
  action: string;
  old_state: string | null;
  new_state: string | null;
  actor_label: string;
  actor_role: string;
  reason: string | null;
  created_at: Date | string;
}

function toEventDTO(row: EventRow): EventDTO {
  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at;
  return {
    id: Number(row.id),
    action: row.action,
    oldState: row.old_state,
    newState: row.new_state,
    actorLabel: row.actor_label,
    actorRole: row.actor_role,
    reason: row.reason,
    createdAt,
  };
}

/** Incidents the resident reported or supports, newest first, at most 50. */
export async function listMine(viewer: Viewer): Promise<IncidentDTO[]> {
  const { rows } = await pool.query<IncidentViewRow>(
    `${VIEW_QUERY}
     where i.created_by = $1
        or exists (select 1 from incident_supporters s2
                    where s2.incident_id = i.id and s2.user_id = $1)
     order by i.created_at desc, i.id desc
     limit 50`,
    [viewer.id, viewer.id],
  );
  return rows.map((row) => toIncidentDTO(row, viewer));
}

/** Full detail for the reporter, supporters, wardens and admins; a summary for others. */
export async function getIncident(
  incidentId: string,
  viewer: Viewer,
): Promise<IncidentDTO> {
  const dto = await loadDto(incidentId, viewer);
  if (await canView(viewer, incidentId)) {
    return dto;
  }
  return redactSummary(dto);
}

/** Events are only for viewers with full detail; everyone else gets 404. */
export async function listEvents(
  incidentId: string,
  viewer: Viewer,
): Promise<EventDTO[]> {
  if (!(await canView(viewer, incidentId))) {
    throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
  }
  const { rows } = await pool.query<EventRow>(
    `select id, action, old_state, new_state, actor_label, actor_role, reason, created_at
     from incident_events
     where incident_id = $1
     order by created_at asc, id asc`,
    [incidentId],
  );
  return rows.map(toEventDTO);
}

export const adminCloseSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, 'Give a reason.')
    .max(1000, 'Keep the reason under 1000 characters.')
    .refine(hasNoNul, NO_NUL_MESSAGE),
  version: z.number().int().nonnegative(),
});

export type AdminCloseInput = z.infer<typeof adminCloseSchema>;

/** Parse the admin-close body and return 422 VALIDATION on any problem. */
export function parseAdminCloseBody(body: unknown): AdminCloseInput {
  const parsed = adminCloseSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const message = first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'Invalid body.';
    throw new AppError(422, 'VALIDATION', message);
  }
  return parsed.data;
}

/**
 * Admin override. Status changes only through applyTransition.
 * The caller emits 'incident.transitioned' after this returns.
 */
export async function adminClose(options: {
  incidentId: string;
  input: AdminCloseInput;
  user: Viewer & { name?: string };
}): Promise<IncidentDTO> {
  const { incidentId, input, user } = options;
  await withTx(async (client) => {
    await applyTransition(client, {
      incidentId,
      action: 'admin_close',
      actor: { id: user.id, role: 'admin', label: user.name ?? 'Admin' },
      expectedVersion: input.version,
      reason: input.reason,
    });
  });
  return loadDto(incidentId, user);
}

/** True only for the (created_by, idempotency_key) unique constraint. */
function isIdempotencyConflict(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const pgErr = err as { code?: string; constraint?: string };
  return (
    pgErr.code === '23505' &&
    pgErr.constraint === 'incidents_created_by_idempotency_key_key'
  );
}

function isForeignKeyError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  return (err as { code?: string }).code === '23503';
}

async function findByKey(client: PoolClient, userId: string, key: string): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    'select id from incidents where created_by = $1 and idempotency_key = $2',
    [userId, key],
  );
  return rows[0]?.id ?? null;
}

/**
 * Insert one incident and its 'created' event in one transaction.
 * A repeat of the same (user, Idempotency-Key) returns the stored incident.
 * The caller emits 'incident.created' after this returns, and only when created is true.
 */
export async function createIncident(options: {
  input: CreateIncidentInput;
  user: Viewer;
  idempotencyKey: string;
}): Promise<CreateIncidentResult> {
  const { input, user, idempotencyKey } = options;
  const isFood = input.category === 'food';

  try {
    const incidentId = await withTx(async (client) => {
      await assertReferences(client, input);

      const inserted = await client.query<{ id: string }>(
        `insert into incidents
           (category, severity, description, location_id, mess_id, meal, occurred_at,
            created_by, idempotency_key)
         values ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now()), $8, $9)
         returning id`,
        [
          input.category,
          input.severity ?? 'medium',
          input.description,
          input.locationId ?? null,
          // Non-food reports never store a mess or a meal.
          isFood ? input.messId ?? null : null,
          isFood ? input.meal ?? null : null,
          input.occurredAt ?? null,
          user.id,
          idempotencyKey,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new AppError(500, 'INTERNAL', 'Could not create the incident.');

      await client.query(
        `insert into incident_events
           (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, reason)
         values ($1, $2, 'resident', 'Resident', 'created', null, 'open', null)`,
        [row.id, user.id],
      );

      return row.id;
    });

    return { created: true, dto: await loadDto(incidentId, user) };
  } catch (err) {
    if (isIdempotencyConflict(err)) {
      const existing = await withTx((client) => findByKey(client, user.id, idempotencyKey));
      if (existing) {
        return { created: false, dto: await loadDto(existing, user) };
      }
    }
    if (isForeignKeyError(err)) {
      throw new AppError(422, 'VALIDATION', 'Unknown location or mess.');
    }
    throw err;
  }
}
