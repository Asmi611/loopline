import { z } from 'zod';
import type { IncidentDTO, Status } from '../../../../shared/contract.js';
import { pool, withTx } from '../../core/db.js';
import { toIncidentDTO } from '../../core/dto.js';
import type { IncidentViewRow, Viewer } from '../../core/dto.js';
import { AppError } from '../../core/errors.js';
import { applyTransition } from '../../core/stateMachine.js';
import { generateWorkerToken, hashWorkerToken } from '../worker/service.js';

const STATUSES = [
  'open',
  'acknowledged',
  'assigned',
  'in_progress',
  'waiting',
  'awaiting_confirmation',
  'verified_closed',
  'closed_unverified',
  'reopened',
] as const satisfies readonly Status[];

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

const STAFF_STATUS_ACTIONS = ['start', 'need_part', 'done'] as const;
const REASON_MAX = 1000;
const WORKER_NAME_MAX = 120;
const DEFAULT_WORKER_LINK_HOURS = 24;
const DEFAULT_APP_URL = 'http://localhost:5173';
const NO_NUL_MESSAGE = 'Use plain text. A NUL character is not allowed.';

function hasNoNul(value: string): boolean {
  return !value.includes('\u0000');
}

function emptyToUndefined(value: unknown): unknown {
  return value === '' ? undefined : value;
}

function parseWithSchema<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const message = first
      ? `${first.path.join('.') || 'body'}: ${first.message}`
      : 'Invalid request.';
    throw new AppError(422, 'VALIDATION', message);
  }
  return parsed.data;
}

export interface StaffUser {
  id: string;
  name: string;
  role: 'resident' | 'warden' | 'admin';
  block: string | null;
}

export interface StaffQueueItemDTO extends IncidentDTO {
  ageHours: number;
  overdue: boolean;
  relatedCount: number;
}

interface StaffQueueRow extends IncidentViewRow {
  age_hours: number | string;
  overdue: boolean;
  related_count: number | string;
}

export const queueQuerySchema = z.object({
  status: z.preprocess(emptyToUndefined, z.enum(STATUSES).optional()),
  category: z.preprocess(emptyToUndefined, z.enum(CATEGORIES).optional()),
});

export type QueueQuery = z.infer<typeof queueQuerySchema>;

const versionField = z.number().int().nonnegative();

export const acknowledgeSchema = z.object({
  version: versionField,
});

export type AcknowledgeInput = z.infer<typeof acknowledgeSchema>;

export const assignSchema = z.object({
  version: versionField,
  workerName: z
    .string()
    .trim()
    .min(1, 'Worker name is required.')
    .max(WORKER_NAME_MAX, 'Keep the worker name under 120 characters.')
    .refine(hasNoNul, NO_NUL_MESSAGE),
  dueAt: z.iso
    .datetime({ offset: true })
    .refine((value) => Date.parse(value) > Date.now(), 'dueAt must be in the future.'),
});

export type AssignInput = z.infer<typeof assignSchema>;

export interface AssignResult {
  incident: IncidentDTO;
  workerUrl: string;
}

export interface RevokeLinkResult {
  ok: true;
  revokedCount: number;
}

export const statusSchema = z
  .object({
    version: versionField,
    action: z.enum(STAFF_STATUS_ACTIONS),
    reason: z
      .string()
      .trim()
      .max(REASON_MAX, 'Keep the reason under 1000 characters.')
      .refine(hasNoNul, NO_NUL_MESSAGE)
      .optional(),
    reviewAt: z.iso.datetime({ offset: true }).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action === 'need_part') {
      if (!value.reason || value.reason.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['reason'],
          message: 'Action "need_part" needs a reason.',
        });
      }
      if (!value.reviewAt) {
        ctx.addIssue({
          code: 'custom',
          path: ['reviewAt'],
          message: 'Action "need_part" needs a valid reviewAt.',
        });
      }
    }
  });

export type StatusInput = z.infer<typeof statusSchema>;

export function parseQueueQuery(query: unknown): QueueQuery {
  return parseWithSchema(queueQuerySchema, query);
}

/** Unknown or malformed incident ids give 404, never 500. */
export function parseIncidentId(value: unknown): string {
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) {
    throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
  }
  return parsed.data;
}

export function parseAcknowledgeBody(body: unknown): AcknowledgeInput {
  return parseWithSchema(acknowledgeSchema, body);
}

export function parseAssignBody(body: unknown): AssignInput {
  return parseWithSchema(assignSchema, body);
}

function getWorkerLinkHours(): number {
  const raw = process.env.WORKER_LINK_HOURS?.trim();
  if (!raw) return DEFAULT_WORKER_LINK_HOURS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_WORKER_LINK_HOURS;
  return parsed;
}

function getAppBaseUrl(): string {
  return (process.env.APP_URL?.trim() || DEFAULT_APP_URL).replace(/\/+$/, '');
}

export function parseStatusBody(body: unknown): StatusInput {
  return parseWithSchema(statusSchema, body);
}

const VIEW_COLUMNS = `
  i.id, i.code, i.category, i.severity, i.description,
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
           where s.incident_id = i.id and s.user_id = $1) as is_supporter,
  i.reopen_count, i.flagged
`;

const VIEW_JOINS = `
  from incidents i
  left join locations l on l.id = i.location_id
  left join messes m on m.id = i.mess_id
  left join users o on o.id = i.owner_id
  left join users r on r.id = i.created_by
`;

async function loadDto(incidentId: string, viewer: Viewer): Promise<IncidentDTO> {
  // Read outside the write transaction: the row is committed by now.
  const { rows } = await pool.query<IncidentViewRow>(
    `select ${VIEW_COLUMNS} ${VIEW_JOINS} where i.id = $2`,
    [viewer.id, incidentId],
  );
  const row = rows[0];
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
  return toIncidentDTO(row, viewer);
}

/**
 * Staff triage queue in a single query (no N+1 for relatedCount).
 * Default excludes closed statuses; explicit status/category filters apply when passed.
 * Sort order: severe first, then overdue, then oldest.
 */
export async function listQueue(
  viewer: Viewer,
  query: QueueQuery,
): Promise<StaffQueueItemDTO[]> {
  const params: unknown[] = [viewer.id];
  const conditions: string[] = [];

  if (query.status) {
    params.push(query.status);
    conditions.push(`i.status = $${params.length}`);
  } else {
    conditions.push(`i.status not in ('verified_closed', 'closed_unverified')`);
  }

  if (query.category) {
    params.push(query.category);
    conditions.push(`i.category = $${params.length}`);
  }

  const whereSql = conditions.length > 0 ? `where ${conditions.join(' and ')}` : '';

  const { rows } = await pool.query<StaffQueueRow>(
    `select ${VIEW_COLUMNS},
            extract(epoch from (now() - i.created_at)) / 3600.0 as age_hours,
            (i.due_at is not null
             and i.due_at < now()
             and i.status not in ('verified_closed', 'closed_unverified', 'awaiting_confirmation')) as overdue,
            case
              when l.block is null then 0
              when i.created_at >= now() - interval '30 days' then greatest(coalesce(rel.cnt, 0) - 1, 0)
              else coalesce(rel.cnt, 0)
            end::int as related_count
     ${VIEW_JOINS}
     left join (
       select l2.block, i2.category, count(*)::int as cnt
       from incidents i2
       join locations l2 on l2.id = i2.location_id
       where i2.created_at >= now() - interval '30 days'
       group by l2.block, i2.category
     ) rel on rel.block = l.block and rel.category = i.category
     ${whereSql}
     order by
       case when i.severity = 'severe' then 0 else 1 end asc,
       overdue desc,
       i.created_at asc,
       i.id asc`,
    params,
  );

  return rows.map((row) => ({
    ...toIncidentDTO(row, viewer),
    ageHours: Math.max(0, Number(row.age_hours)),
    overdue: row.overdue,
    relatedCount: Number(row.related_count),
  }));
}

/**
 * Acknowledge an open/reopened incident through applyTransition.
 * The caller emits 'incident.transitioned' after this returns.
 */
export async function acknowledgeIncident(options: {
  rawIncidentId: unknown;
  body: unknown;
  user: StaffUser;
}): Promise<IncidentDTO> {
  const incidentId = parseIncidentId(options.rawIncidentId);
  const input = parseAcknowledgeBody(options.body);
  const { user } = options;

  await withTx(async (client) => {
    await applyTransition(client, {
      incidentId,
      action: 'acknowledge',
      actor: { id: user.id, role: user.role, label: user.name },
      expectedVersion: input.version,
    });
  });

  return loadDto(incidentId, user);
}

/**
 * Assign an incident to a worker and issue a one-ticket link (returned once).
 * applyTransition locks the incident row and revokes older active assignments
 * in the same transaction; only the SHA-256 hash of the token is stored.
 * The caller emits 'incident.transitioned' after this returns.
 */
export async function assignIncident(options: {
  rawIncidentId: unknown;
  body: unknown;
  user: StaffUser;
}): Promise<AssignResult> {
  const incidentId = parseIncidentId(options.rawIncidentId);
  const input = parseAssignBody(options.body);
  const { user } = options;

  const token = generateWorkerToken();
  const tokenHash = hashWorkerToken(token);
  const linkHours = getWorkerLinkHours();

  await withTx(async (client) => {
    await applyTransition(client, {
      incidentId,
      action: 'assign',
      actor: { id: user.id, role: user.role, label: user.name },
      expectedVersion: input.version,
      meta: {
        workerName: input.workerName,
        dueAt: input.dueAt,
      },
    });

    await client.query(
      `insert into assignments (incident_id, worker_name, token_hash, expires_at, created_by)
       values ($1, $2, $3, now() + ($4::double precision * interval '1 hour'), $5)`,
      [incidentId, input.workerName, tokenHash, linkHours, user.id],
    );
  });

  const incident = await loadDto(incidentId, user);
  const workerUrl = `${getAppBaseUrl()}/w#${token}`;

  return { incident, workerUrl };
}

/**
 * Revoke all active worker links for an incident.
 * Locks the incident row FOR UPDATE first to match assign/reopen/worker lock order.
 */
export async function revokeIncidentLink(options: {
  rawIncidentId: unknown;
}): Promise<RevokeLinkResult> {
  const incidentId = parseIncidentId(options.rawIncidentId);

  return withTx(async (client) => {
    const found = await client.query<{ id: string }>(
      'select id from incidents where id = $1 for update',
      [incidentId],
    );
    if (!found.rows[0]) {
      throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
    }

    const result = await client.query(
      'update assignments set revoked_at = now() where incident_id = $1 and revoked_at is null',
      [incidentId],
    );

    return { ok: true, revokedCount: result.rowCount ?? 0 };
  });
}

/**
 * Move an incident through start / need_part / done via applyTransition.
 * BLUEPRINT §4 & stateMachine.ts allow only worker/warden for these actions.
 * The caller emits 'incident.transitioned' after this returns.
 */
export async function updateIncidentStatus(options: {
  rawIncidentId: unknown;
  body: unknown;
  user: StaffUser;
}): Promise<IncidentDTO> {
  const incidentId = parseIncidentId(options.rawIncidentId);
  const input = parseStatusBody(options.body);
  const { user } = options;

  await withTx(async (client) => {
    await applyTransition(client, {
      incidentId,
      action: input.action,
      actor: { id: user.id, role: user.role, label: user.name },
      expectedVersion: input.version,
      reason: input.reason,
      meta: input.action === 'need_part' ? { reviewAt: input.reviewAt } : undefined,
    });
  });

  return loadDto(incidentId, user);
}
