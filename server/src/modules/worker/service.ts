import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import type { Status } from '../../../../shared/contract.js';
import { pool, withTx } from '../../core/db.js';
import { AppError } from '../../core/errors.js';
import { applyTransition } from '../../core/stateMachine.js';

const WORKER_ACTIONS = ['start', 'need_part', 'done'] as const;
const REASON_MAX = 1000;
const NO_NUL_MESSAGE = 'Use plain text. A NUL character is not allowed.';
const INVALID_LINK_MESSAGE = 'This link is invalid or has expired.';

function invalidLinkError(): AppError {
  return new AppError(404, 'NOT_FOUND', INVALID_LINK_MESSAGE);
}

function hasNoNul(value: string): boolean {
  return !value.includes('\u0000');
}

function hasNoWhitespace(value: string): boolean {
  return !/\s/.test(value);
}

export function generateWorkerToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Matches server/test/factories.ts: SHA-256 hex digest of the raw token. */
export function hashWorkerToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const workerTokenSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(hasNoNul)
  .refine(hasNoWhitespace);

/** Missing or malformed tokens return the exact same 404 as invalid/expired/revoked links. */
export function parseWorkerToken(rawHeader: unknown): string {
  const parsed = workerTokenSchema.safeParse(rawHeader);
  if (!parsed.success) {
    throw invalidLinkError();
  }
  return parsed.data;
}

export const workerActionSchema = z
  .object({
    action: z.enum(WORKER_ACTIONS),
    version: z.number().int().nonnegative(),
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

export type WorkerActionInput = z.infer<typeof workerActionSchema>;

export function parseWorkerActionBody(body: unknown): WorkerActionInput {
  const parsed = workerActionSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const message = first
      ? `${first.path.join('.') || 'body'}: ${first.message}`
      : 'Invalid request.';
    throw new AppError(422, 'VALIDATION', message);
  }
  return parsed.data;
}

export interface WorkerTaskDTO {
  code: number;
  category: string;
  severity: string;
  description: string;
  block: string | null;
  floor: string | null;
  room: string | null;
  status: Status;
  version: number;
  due: string | null;
}

interface WorkerTaskRow {
  assignment_id: string;
  incident_id: string;
  first_opened_at: Date | null;
  code: number;
  category: string;
  severity: string;
  description: string;
  block: string | null;
  floor: string | null;
  room: string | null;
  status: Status;
  version: number;
  due_at: Date | null;
}

function toWorkerTaskDTO(row: WorkerTaskRow): WorkerTaskDTO {
  return {
    code: row.code,
    category: row.category,
    severity: row.severity,
    description: row.description,
    block: row.block,
    floor: row.floor,
    room: row.room,
    status: row.status,
    version: row.version,
    due: row.due_at ? row.due_at.toISOString() : null,
  };
}

const WORKER_TASK_SQL = `
  select
    a.id as assignment_id,
    a.incident_id,
    a.first_opened_at,
    i.code,
    i.category,
    i.severity,
    i.description,
    l.block,
    l.floor,
    l.room,
    i.status,
    i.version,
    i.due_at
  from assignments a
  join incidents i on i.id = a.incident_id
  left join locations l on l.id = i.location_id
  where a.token_hash = $1
    and a.revoked_at is null
    and a.expires_at > now()
`;

async function queryActiveTask(
  client: PoolClient | typeof pool,
  tokenHash: string,
): Promise<WorkerTaskRow | null> {
  const { rows } = await client.query<WorkerTaskRow>(WORKER_TASK_SQL, [tokenHash]);
  return rows[0] ?? null;
}

/**
 * Load the worker's assigned task by token hash.
 * Never changes incident status, version, or events; only sets first_opened_at once.
 */
export async function getWorkerTask(rawHeader: unknown): Promise<WorkerTaskDTO> {
  const token = parseWorkerToken(rawHeader);
  const tokenHash = hashWorkerToken(token);

  const row = await queryActiveTask(pool, tokenHash);
  if (!row) {
    throw invalidLinkError();
  }

  if (row.first_opened_at === null) {
    await pool.query(
      `update assignments
       set first_opened_at = now()
       where id = $1 and first_opened_at is null`,
      [row.assignment_id],
    );
  }

  return toWorkerTaskDTO(row);
}

/**
 * Apply start / need_part / done using the worker's link token.
 * Lock order: incident row FOR UPDATE first, then re-verify the token is still active,
 * so concurrent reassign/reopen/revoke cannot race this update.
 * Caller emits 'incident.transitioned' after commit.
 */
export async function applyWorkerAction(
  rawHeader: unknown,
  body: unknown,
): Promise<{ incidentId: string; task: WorkerTaskDTO }> {
  const token = parseWorkerToken(rawHeader);
  const tokenHash = hashWorkerToken(token);

  // Check link validity before parsing body so bad/expired/revoked tokens always return 404.
  const precheck = await pool.query<{ incident_id: string }>(
    `select incident_id
     from assignments
     where token_hash = $1
       and revoked_at is null
       and expires_at > now()`,
    [tokenHash],
  );
  const candidate = precheck.rows[0];
  if (!candidate) {
    throw invalidLinkError();
  }

  const input = parseWorkerActionBody(body);

  return withTx(async (client) => {
    // Lock the incident row first (matches assign, reopen, and revoke-link lock order).
    const lockedIncident = await client.query<{ id: string }>(
      'select id from incidents where id = $1 for update',
      [candidate.incident_id],
    );
    if (!lockedIncident.rows[0]) {
      throw invalidLinkError();
    }

    // Re-check assignment validity while holding the incident lock.
    const verified = await client.query<{ id: string; incident_id: string; worker_name: string }>(
      `select id, incident_id, worker_name
       from assignments
       where token_hash = $1
         and incident_id = $2
         and revoked_at is null
         and expires_at > now()`,
      [tokenHash, candidate.incident_id],
    );
    const assignment = verified.rows[0];
    if (!assignment) {
      throw invalidLinkError();
    }

    await applyTransition(client, {
      incidentId: assignment.incident_id,
      action: input.action,
      actor: { id: null, role: 'worker', label: assignment.worker_name },
      expectedVersion: input.version,
      reason: input.reason,
      meta: input.action === 'need_part' ? { reviewAt: input.reviewAt } : undefined,
    });

    const updated = await queryActiveTask(client, tokenHash);
    if (!updated) {
      throw invalidLinkError();
    }

    return {
      incidentId: assignment.incident_id,
      task: toWorkerTaskDTO(updated),
    };
  });
}
