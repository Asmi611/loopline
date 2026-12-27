import type { PoolClient } from 'pg';
import type { Action, Status } from '../../../shared/contract.js';
import { AppError } from './errors.js';
import { notify } from './notify.js';

export type ActorRole = 'resident' | 'warden' | 'admin' | 'worker' | 'system';

export interface Actor {
  id: string | null;
  role: ActorRole;
  label: string;
}

export interface TransitionMeta {
  dueAt?: string;
  reviewAt?: string;
  workerName?: string;
}

export interface TransitionInput {
  incidentId: string;
  action: Action;
  actor: Actor;
  expectedVersion?: number;
  reason?: string;
  meta?: TransitionMeta;
}

export interface IncidentRow {
  id: string;
  code: number;
  category: string;
  severity: string;
  description: string;
  location_id: string | null;
  mess_id: string | null;
  meal: string | null;
  occurred_at: Date;
  status: Status;
  owner_id: string | null;
  due_at: Date | null;
  review_at: Date | null;
  created_by: string;
  version: number;
  reopen_count: number;
  flagged: boolean;
  idempotency_key: string | null;
  created_at: Date;
  updated_at: Date;
}

const FROM_STATES: Record<Action, Status[]> = {
  acknowledge: ['open', 'reopened'],
  assign: ['open', 'acknowledged', 'reopened', 'assigned', 'in_progress', 'waiting'],
  start: ['assigned', 'waiting'],
  need_part: ['assigned', 'in_progress'],
  done: ['assigned', 'in_progress', 'waiting'],
  confirm: ['awaiting_confirmation'],
  reopen: ['awaiting_confirmation', 'closed_unverified'],
  timeout: ['awaiting_confirmation'],
  admin_close: [
    'open',
    'acknowledged',
    'assigned',
    'in_progress',
    'waiting',
    'awaiting_confirmation',
    'reopened',
  ],
};

const TO_STATE: Record<Action, Status> = {
  acknowledge: 'acknowledged',
  assign: 'assigned',
  start: 'in_progress',
  need_part: 'waiting',
  done: 'awaiting_confirmation',
  confirm: 'verified_closed',
  reopen: 'reopened',
  timeout: 'closed_unverified',
  admin_close: 'closed_unverified',
};

const ACTION_ROLES: Record<Action, ActorRole[]> = {
  acknowledge: ['warden', 'admin'],
  assign: ['warden', 'admin'],
  start: ['worker', 'warden'],
  need_part: ['worker', 'warden'],
  done: ['worker', 'warden'],
  // Reporter only. The reporter id check below is the second gate.
  confirm: ['resident'],
  reopen: ['resident'],
  timeout: ['system'],
  admin_close: ['admin'],
};

const REPORTER_ONLY: Action[] = ['confirm', 'reopen'];
const REOPEN_WINDOW_DAYS = 7;

export const REOPEN_WINDOW_MS = REOPEN_WINDOW_DAYS * 24 * 60 * 60 * 1000;

function requireReason(action: Action, reason: string | undefined): string {
  const trimmed = (reason ?? '').trim();
  if (trimmed.length === 0) {
    throw new AppError(422, 'VALIDATION', `Action "${action}" needs a reason.`);
  }
  return trimmed;
}

function requireDate(action: Action, value: string | undefined, field: string): string {
  if (!value || Number.isNaN(Date.parse(value))) {
    throw new AppError(422, 'VALIDATION', `Action "${action}" needs a valid ${field}.`);
  }
  return value;
}

async function lastClosedAt(client: PoolClient, incidentId: string): Promise<Date | null> {
  const { rows } = await client.query<{ created_at: Date }>(
    `select created_at from incident_events
     where incident_id = $1 and new_state = 'closed_unverified'
     order by created_at desc, id desc
     limit 1`,
    [incidentId],
  );
  return rows[0]?.created_at ?? null;
}

/**
 * The ONLY way to change incident status.
 * Order: version (409) -> from-state (409) -> role/reporter (403) -> required fields (422).
 */
export async function applyTransition(
  client: PoolClient,
  input: TransitionInput,
): Promise<IncidentRow> {
  const { incidentId, action, actor, expectedVersion, reason, meta } = input;

  const found = await client.query<IncidentRow>(
    'select * from incidents where id = $1 for update',
    [incidentId],
  );
  const row = found.rows[0];
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
  }

  if (expectedVersion !== undefined && expectedVersion !== row.version) {
    throw new AppError(409, 'VERSION_CONFLICT', 'This incident changed. Refresh and try again.');
  }

  const oldState = row.status;
  if (!FROM_STATES[action].includes(oldState)) {
    throw new AppError(409, 'BAD_STATE', `Cannot "${action}" an incident in state "${oldState}".`);
  }

  if (!ACTION_ROLES[action].includes(actor.role)) {
    throw new AppError(403, 'FORBIDDEN', `Role "${actor.role}" cannot "${action}".`);
  }

  if (REPORTER_ONLY.includes(action)) {
    if (actor.id === null || actor.id !== row.created_by) {
      throw new AppError(403, 'FORBIDDEN', 'Only the reporter can do this.');
    }
  }

  const sets: string[] = ['status = $2', 'version = version + 1', 'updated_at = now()'];
  const params: unknown[] = [incidentId, TO_STATE[action]];

  const push = (sql: string, value: unknown): void => {
    params.push(value);
    sets.push(sql.replace('?', `$${params.length}`));
  };

  switch (action) {
    case 'assign': {
      requireDate(action, meta?.dueAt, 'due date (meta.dueAt)');
      if (!meta?.workerName || meta.workerName.trim().length === 0) {
        throw new AppError(422, 'VALIDATION', 'Action "assign" needs meta.workerName.');
      }
      push('owner_id = ?', actor.id);
      push('due_at = ?', meta.dueAt);
      break;
    }
    case 'need_part': {
      requireReason(action, reason);
      requireDate(action, meta?.reviewAt, 'review date (meta.reviewAt)');
      push('review_at = ?', meta?.reviewAt);
      break;
    }
    case 'reopen': {
      requireReason(action, reason);
      if (oldState === 'closed_unverified') {
        const closedAt = await lastClosedAt(client, incidentId);
        const closedTime = closedAt ? closedAt.getTime() : row.updated_at.getTime();
        if (Date.now() - closedTime > REOPEN_WINDOW_MS) {
          throw new AppError(
            422,
            'REOPEN_WINDOW_EXPIRED',
            'This incident was closed more than 7 days ago. Ask a warden for a new report.',
          );
        }
      }
      sets.push('reopen_count = reopen_count + 1');
      break;
    }
    case 'admin_close': {
      requireReason(action, reason);
      break;
    }
    case 'acknowledge':
    case 'start':
    case 'done':
    case 'confirm':
    case 'timeout':
      break;
  }

  const updated = await client.query<IncidentRow>(
    `update incidents set ${sets.join(', ')} where id = $1 returning *`,
    params,
  );
  const next = updated.rows[0];
  if (!next) {
    throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
  }

  if (action === 'assign' || action === 'reopen') {
    await client.query(
      'update assignments set revoked_at = now() where incident_id = $1 and revoked_at is null',
      [incidentId],
    );
  }

  const actorLabel = actor.role === 'resident' ? 'Resident' : actor.label;
  const event = await client.query<{ id: string }>(
    `insert into incident_events
       (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id`,
    [
      incidentId,
      actor.id,
      actor.role,
      actorLabel,
      action,
      oldState,
      next.status,
      reason?.trim() ? reason.trim() : null,
    ],
  );
  const eventId = event.rows[0]?.id;

  if (action === 'done' && eventId) {
    await notify(client, {
      recipientId: row.created_by,
      incidentId,
      body: `Incident #${row.code} is marked done. Confirm the fix or reopen it.`,
      key: `done:${incidentId}:${eventId}`,
    });
  }

  return next;
}
