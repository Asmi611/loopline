import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { pool, withTx } from '../../src/core/db.js';
import { applyTransition } from '../../src/core/stateMachine.js';
import type { Actor } from '../../src/core/stateMachine.js';
import type { Action } from '../../../shared/contract.js';
import { makeAssignment, makeIncident, makeUser, resetDb } from '../factories.js';

const workerActor: Actor = { id: null, role: 'worker', label: 'Ravi (worker)' };
const systemActor: Actor = { id: null, role: 'system', label: 'System' };

const dueAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const reviewAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

async function transition(incidentId: string, action: Action, actor: Actor, extra: {
  expectedVersion?: number;
  reason?: string;
  meta?: { dueAt?: string; reviewAt?: string; workerName?: string };
} = {}) {
  return withTx((client) => applyTransition(client, { incidentId, action, actor, ...extra }));
}

async function events(incidentId: string) {
  const { rows } = await pool.query(
    'select action, old_state, new_state, actor_label, actor_role from incident_events where incident_id = $1 order by id',
    [incidentId],
  );
  return rows;
}

describe('state machine', () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await pool.end();
  });

  it('acknowledge: open -> acknowledged by a warden, with one event', async () => {
    const incident = await makeIncident();
    const warden = await makeUser('warden');

    const row = await transition(incident.id, 'acknowledge', {
      id: warden.id,
      role: 'warden',
      label: warden.name,
    });

    expect(row.status).toBe('acknowledged');
    expect(row.version).toBe(incident.version + 1);
    const list = await events(incident.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ action: 'acknowledge', old_state: 'open', new_state: 'acknowledged' });
  });

  it('assign: sets owner_id to the actor and due_at to meta.dueAt, and revokes the old link', async () => {
    const incident = await makeIncident();
    const warden = await makeUser('warden');
    const oldLink = await makeAssignment(incident.id, { workerName: 'Old Worker' });

    const row = await transition(incident.id, 'assign', { id: warden.id, role: 'warden', label: warden.name }, {
      meta: { dueAt, workerName: 'Ravi' },
    });

    expect(row.status).toBe('assigned');
    expect(row.owner_id).toBe(warden.id);
    expect(row.due_at).not.toBeNull();
    expect(new Date(row.due_at as unknown as string).toISOString()).toBe(new Date(dueAt).toISOString());
    const old = await pool.query('select revoked_at from assignments where id = $1', [oldLink.id]);
    expect(old.rows[0]?.revoked_at).not.toBeNull();
  });

  it('start: assigned -> in_progress by a worker', async () => {
    const incident = await makeIncident({}, { status: 'assigned' });

    const row = await transition(incident.id, 'start', workerActor);

    expect(row.status).toBe('in_progress');
    expect((await events(incident.id))[0]).toMatchObject({
      action: 'start',
      actor_role: 'worker',
      old_state: 'assigned',
      new_state: 'in_progress',
    });
  });

  it('need_part: in_progress -> waiting with a review time and a reason', async () => {
    const incident = await makeIncident({}, { status: 'in_progress' });

    const row = await transition(incident.id, 'need_part', workerActor, {
      reason: 'Waiting for a spare tap washer',
      meta: { reviewAt },
    });

    expect(row.status).toBe('waiting');
    expect(row.review_at).not.toBeNull();
    expect((await events(incident.id))[0]).toMatchObject({
      action: 'need_part',
      new_state: 'waiting',
    });
  });

  it('done: assigned -> awaiting_confirmation and notifies the reporter once', async () => {
    const reporter = await makeUser('resident');
    const incident = await makeIncident({ created_by: reporter.id }, { status: 'assigned' });

    const row = await transition(incident.id, 'done', workerActor);

    expect(row.status).toBe('awaiting_confirmation');
    const notes = await pool.query(
      'select body, recipient_id, idempotency_key from notifications where incident_id = $1',
      [incident.id],
    );
    expect(notes.rowCount).toBe(1);
    expect(notes.rows[0]?.recipient_id).toBe(reporter.id);
    expect(notes.rows[0]?.idempotency_key).toMatch(new RegExp(`^done:${incident.id}:\\d+$`));
  });

  it('confirm: awaiting_confirmation -> verified_closed by the reporter only', async () => {
    const reporter = await makeUser('resident');
    const other = await makeUser('resident');
    const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });

    await expect(
      transition(incident.id, 'confirm', { id: other.id, role: 'resident', label: 'Resident' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    const row = await transition(incident.id, 'confirm', {
      id: reporter.id,
      role: 'resident',
      label: 'Resident',
    });

    expect(row.status).toBe('verified_closed');
    expect((await events(incident.id))[0]).toMatchObject({
      action: 'confirm',
      actor_label: 'Resident',
      new_state: 'verified_closed',
    });
  });

  it('reopen: awaiting_confirmation -> reopened, adds 1 to reopen_count', async () => {
    const reporter = await makeUser('resident');
    const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });

    const row = await transition(
      incident.id,
      'reopen',
      { id: reporter.id, role: 'resident', label: 'Resident' },
      { reason: 'The tap still drips' },
    );

    expect(row.status).toBe('reopened');
    expect(row.reopen_count).toBe(1);
  });

  it('timeout: awaiting_confirmation -> closed_unverified by the system', async () => {
    const incident = await makeIncident({}, { status: 'awaiting_confirmation' });

    const row = await transition(incident.id, 'timeout', systemActor);

    expect(row.status).toBe('closed_unverified');
    expect((await events(incident.id))[0]).toMatchObject({
      action: 'timeout',
      actor_role: 'system',
    });
  });

  it('admin_close: rejects a closed incident and closes an open one with a reason', async () => {
    const admin = await makeUser('admin');
    const adminActor: Actor = { id: admin.id, role: 'admin', label: admin.name };
    const closed = await makeIncident({}, { status: 'verified_closed' });
    const unverified = await makeIncident({}, { status: 'closed_unverified' });
    const open = await makeIncident();

    await expect(transition(closed.id, 'admin_close', adminActor, { reason: 'x' })).rejects.toMatchObject({
      status: 409,
      code: 'BAD_STATE',
    });
    await expect(
      transition(unverified.id, 'admin_close', adminActor, { reason: 'x' }),
    ).rejects.toMatchObject({ status: 409, code: 'BAD_STATE' });

    const row = await transition(open.id, 'admin_close', adminActor, { reason: 'Duplicate report' });
    expect(row.status).toBe('closed_unverified');
  });

  it('version conflict: a stale expectedVersion gives 409 VERSION_CONFLICT', async () => {
    const incident = await makeIncident();
    const warden = await makeUser('warden');

    await expect(
      transition(
        incident.id,
        'acknowledge',
        { id: warden.id, role: 'warden', label: warden.name },
        { expectedVersion: incident.version + 5 },
      ),
    ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
  });

  it('reopen from closed_unverified: allowed inside 7 days, rejected after', async () => {
    const reporter = await makeUser('resident');
    const reporterActor: Actor = { id: reporter.id, role: 'resident', label: 'Resident' };
    const recent = await makeIncident({ created_by: reporter.id }, { status: 'closed_unverified' });
    const old = await makeIncident({ created_by: reporter.id }, { status: 'closed_unverified' });

    const recentRow = await transition(recent.id, 'reopen', reporterActor, { reason: 'Still broken' });
    expect(recentRow.status).toBe('reopened');

    await pool.query(
      `insert into incident_events (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, reason, created_at)
       values ($1, null, 'system', 'System', 'timeout', 'awaiting_confirmation', 'closed_unverified', null, now() - interval '8 days')`,
      [old.id],
    );
    await expect(transition(old.id, 'reopen', reporterActor, { reason: 'Too late' })).rejects.toMatchObject({
      status: 422,
      code: 'REOPEN_WINDOW_EXPIRED',
    });
  });

  it('factories: assignment token is stored only as a SHA-256 hash', async () => {
    const incident = await makeIncident();
    const assignment = await makeAssignment(incident.id, { token: 'known-token' });
    const { rows } = await pool.query('select token_hash from assignments where id = $1', [assignment.id]);
    expect(rows[0]?.token_hash).toBe(createHash('sha256').update('known-token').digest('hex'));
  });
});
