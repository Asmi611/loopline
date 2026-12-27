import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool, withTx } from '../../src/core/db.js';
import { applyTransition } from '../../src/core/stateMachine.js';
import type { Actor } from '../../src/core/stateMachine.js';
import type { Action, Status } from '../../../shared/contract.js';
import { makeAssignment, makeIncident, makeUser, resetDb } from '../factories.js';
import type { TestIncident, TestUser } from '../factories.js';

const workerActor: Actor = { id: null, role: 'worker', label: 'Ravi (worker)' };
const systemActor: Actor = { id: null, role: 'system', label: 'System' };

const dueAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const reviewAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

type TestRole = 'resident' | 'warden' | 'admin' | 'worker' | 'system';

const ALL_STATES: Status[] = [
  'open',
  'acknowledged',
  'assigned',
  'in_progress',
  'waiting',
  'awaiting_confirmation',
  'verified_closed',
  'closed_unverified',
  'reopened',
];

const ALL_ROLES: TestRole[] = ['resident', 'warden', 'admin', 'worker', 'system'];

interface BlueprintRule {
  action: Action;
  from: Status[];
  to: Status;
  roles: TestRole[];
  needs?: { reason?: boolean; dueAt?: boolean; workerName?: boolean; reviewAt?: boolean };
}

// Written out from Blueprint section 4. Do not import this table from stateMachine.ts.
const BLUEPRINT: BlueprintRule[] = [
  { action: 'acknowledge', from: ['open', 'reopened'], to: 'acknowledged', roles: ['warden', 'admin'] },
  {
    action: 'assign',
    from: ['open', 'acknowledged', 'reopened', 'assigned', 'in_progress', 'waiting'],
    to: 'assigned',
    roles: ['warden', 'admin'],
    needs: { dueAt: true, workerName: true },
  },
  { action: 'start', from: ['assigned', 'waiting'], to: 'in_progress', roles: ['worker', 'warden'] },
  {
    action: 'need_part',
    from: ['assigned', 'in_progress'],
    to: 'waiting',
    roles: ['worker', 'warden'],
    needs: { reason: true, reviewAt: true },
  },
  {
    action: 'done',
    from: ['assigned', 'in_progress', 'waiting'],
    to: 'awaiting_confirmation',
    roles: ['worker', 'warden'],
  },
  {
    action: 'confirm',
    from: ['awaiting_confirmation'],
    to: 'verified_closed',
    roles: ['resident'],
  },
  {
    action: 'reopen',
    from: ['awaiting_confirmation', 'closed_unverified'],
    to: 'reopened',
    roles: ['resident'],
    needs: { reason: true },
  },
  { action: 'timeout', from: ['awaiting_confirmation'], to: 'closed_unverified', roles: ['system'] },
  {
    action: 'admin_close',
    from: [
      'open',
      'acknowledged',
      'assigned',
      'in_progress',
      'waiting',
      'awaiting_confirmation',
      'reopened',
    ],
    to: 'closed_unverified',
    roles: ['admin'],
    needs: { reason: true },
  },
];

interface TransitionExtra {
  expectedVersion?: number;
  reason?: string;
  meta?: { dueAt?: string; reviewAt?: string; workerName?: string };
}

interface IncidentState {
  status: Status;
  version: number;
  event_count: number;
}

interface TestActors {
  reporter: TestUser;
  other: TestUser;
  actors: Record<TestRole, Actor>;
}

async function makeActors(): Promise<TestActors> {
  const reporter = await makeUser('resident');
  const other = await makeUser('resident');
  const warden = await makeUser('warden');
  const admin = await makeUser('admin');

  return {
    reporter,
    other,
    actors: {
      resident: { id: reporter.id, role: 'resident', label: 'Resident' },
      warden: { id: warden.id, role: 'warden', label: warden.name },
      admin: { id: admin.id, role: 'admin', label: admin.name },
      worker: workerActor,
      system: systemActor,
    },
  };
}

async function transition(incidentId: string, action: Action, actor: Actor, extra: TransitionExtra = {}) {
  return withTx((client) => applyTransition(client, { incidentId, action, actor, ...extra }));
}

async function events(incidentId: string, client?: PoolClient) {
  const runner = client ?? pool;
  const { rows } = await runner.query(
    'select action, old_state, new_state, actor_label, actor_role from incident_events where incident_id = $1 order by id',
    [incidentId],
  );
  return rows;
}

async function readState(incidentId: string, client?: PoolClient): Promise<IncidentState> {
  const runner = client ?? pool;
  const { rows } = await runner.query<IncidentState>(
    `select i.status, i.version,
       (select count(*)::int from incident_events e where e.incident_id = i.id) as event_count
     from incidents i where i.id = $1`,
    [incidentId],
  );
  const row = rows[0];
  if (!row) throw new Error('Incident not found');
  return row;
}

async function expectUnchanged(
  incidentId: string,
  before: IncidentState,
  client?: PoolClient,
): Promise<void> {
  expect(await readState(incidentId, client)).toEqual(before);
}

function extraFor(rule: BlueprintRule): TransitionExtra {
  return {
    reason: rule.needs?.reason ? 'Synthetic reason' : undefined,
    meta: rule.needs
      ? {
          dueAt: rule.needs.dueAt ? dueAt : undefined,
          workerName: rule.needs.workerName ? 'Synthetic Worker' : undefined,
          reviewAt: rule.needs.reviewAt ? reviewAt : undefined,
        }
      : undefined,
  };
}

describe('state machine', () => {
  beforeEach(async () => {
    await resetDb();
  }, 60_000);

  afterAll(async () => {
    await pool.end();
  }, 30_000);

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

  it('Blueprint matrix: every legal action/from-state/role passes, every other combination is rejected', async () => {
    const { reporter, actors } = await makeActors();
    let legalSeen = 0;
    let rejectedSeen = 0;

    // One base incident per state. Rejected calls never change it, so all rules share it.
    const baseByState = new Map<Status, { id: string; before: IncidentState }>();
    for (const state of ALL_STATES) {
      const incident = await makeIncident({ created_by: reporter.id }, { status: state });
      baseByState.set(state, { id: incident.id, before: await readState(incident.id) });
    }

    // One fresh incident for each legal combination. The matrix changes it inside one transaction.
    const legalIncidents: TestIncident[] = [];
    for (const rule of BLUEPRINT) {
      for (const from of ALL_STATES) {
        if (!rule.from.includes(from)) continue;
        for (const _role of rule.roles) {
          legalIncidents.push(await makeIncident({ created_by: reporter.id }, { status: from }));
        }
      }
    }
    let legalIndex = 0;

    const client = await pool.connect();
    try {
      await client.query('begin');

      for (const rule of BLUEPRINT) {
        for (const from of ALL_STATES) {
          const stateAllowed = rule.from.includes(from);
          const legalRoles = stateAllowed ? rule.roles : [];
          const rejectedRoles = ALL_ROLES.filter((role) => !legalRoles.includes(role));
          const base = baseByState.get(from);
          if (!base) throw new Error(`No base incident for state ${from}`);

          for (const role of rejectedRoles) {
            const expected = stateAllowed
              ? { status: 403, code: 'FORBIDDEN' }
              : { status: 409, code: 'BAD_STATE' };

            await expect(
              applyTransition(client, {
                incidentId: base.id,
                action: rule.action,
                actor: actors[role],
                ...extraFor(rule),
              }),
            ).rejects.toMatchObject(expected);

            await expectUnchanged(base.id, base.before, client);
            rejectedSeen += 1;
          }

          for (const role of legalRoles) {
            const fresh = legalIncidents[legalIndex];
            legalIndex += 1;
            if (!fresh) throw new Error('Missing legal matrix incident');

            const row = await applyTransition(client, {
              incidentId: fresh.id,
              action: rule.action,
              actor: actors[role],
              ...extraFor(rule),
            });

            expect(row.status).toBe(rule.to);
            expect(row.version).toBe(fresh.version + 1);

            const list = await events(fresh.id, client);
            expect(list).toHaveLength(1);
            expect(list[0]).toMatchObject({ action: rule.action, old_state: from, new_state: rule.to });
            legalSeen += 1;
          }
        }
      }

      expect(legalSeen).toBe(
        BLUEPRINT.reduce((sum, rule) => sum + rule.from.length * rule.roles.length, 0),
      );
      expect(legalSeen + rejectedSeen).toBe(BLUEPRINT.length * ALL_STATES.length * ALL_ROLES.length);
      expect(legalIndex).toBe(legalIncidents.length);
    } finally {
      try {
        await client.query('rollback');
      } finally {
        client.release();
      }
    }
  }, 300_000);

  it('confirm and reopen: warden or admin gives 403 even with the reporter id', async () => {
    const { reporter, other, actors } = await makeActors();
    const outsiderActors: Actor[] = [
      { id: other.id, role: 'resident', label: 'Resident' },
      actors.worker,
      actors.system,
      actors.warden,
      { id: reporter.id, role: 'warden', label: actors.warden.label },
      actors.admin,
      { id: reporter.id, role: 'admin', label: actors.admin.label },
    ];

    for (const state of ['awaiting_confirmation', 'closed_unverified'] as Status[]) {
      for (const [action, extra] of [
        ['confirm', {}],
        ['reopen', { reason: 'Still broken' }],
      ] as [Action, TransitionExtra][]) {
        if (action === 'confirm' && state !== 'awaiting_confirmation') continue;

        const incident = await makeIncident({ created_by: reporter.id }, { status: state });
        const before = await readState(incident.id);

        for (const actor of outsiderActors) {
          await expect(transition(incident.id, action, actor, extra)).rejects.toMatchObject({
            status: 403,
            code: 'FORBIDDEN',
          });
          await expectUnchanged(incident.id, before);
        }
      }
    }
  }, 60_000);

  it('required fields: missing reason, dueAt, workerName or reviewAt gives 422 and changes nothing', async () => {
    const { reporter, actors } = await makeActors();
    const cases: Array<{
      action: Action;
      status: Status;
      actor: Actor;
      extra: TransitionExtra;
    }> = [
      { action: 'assign', status: 'open', actor: actors.warden, extra: { meta: { workerName: 'Worker' } } },
      { action: 'assign', status: 'open', actor: actors.warden, extra: { meta: { dueAt } } },
      {
        action: 'assign',
        status: 'open',
        actor: actors.warden,
        extra: { meta: { dueAt, workerName: '   ' } },
      },
      {
        action: 'assign',
        status: 'open',
        actor: actors.warden,
        extra: { meta: { dueAt: 'not-a-date', workerName: 'Worker' } },
      },
      { action: 'need_part', status: 'assigned', actor: actors.worker, extra: { meta: { reviewAt } } },
      {
        action: 'need_part',
        status: 'assigned',
        actor: actors.worker,
        extra: { reason: 'Waiting for a part' },
      },
      {
        action: 'need_part',
        status: 'assigned',
        actor: actors.worker,
        extra: { reason: 'Waiting for a part', meta: { reviewAt: 'not-a-date' } },
      },
      { action: 'reopen', status: 'awaiting_confirmation', actor: actors.resident, extra: {} },
      {
        action: 'reopen',
        status: 'awaiting_confirmation',
        actor: actors.resident,
        extra: { reason: '   ' },
      },
      { action: 'admin_close', status: 'open', actor: actors.admin, extra: {} },
    ];

    for (const item of cases) {
      const incident = await makeIncident({ created_by: reporter.id }, { status: item.status });
      const before = await readState(incident.id);

      await expect(transition(incident.id, item.action, item.actor, item.extra)).rejects.toMatchObject({
        status: 422,
      });
      await expectUnchanged(incident.id, before);
    }
  }, 60_000);

  it('stale expectedVersion: 409 VERSION_CONFLICT and no change', async () => {
    const { reporter, actors } = await makeActors();
    const incident = await makeIncident({ created_by: reporter.id });
    const before = await readState(incident.id);

    await expect(
      transition(incident.id, 'acknowledge', actors.warden, {
        expectedVersion: incident.version + 1,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });

    await expectUnchanged(incident.id, before);
  });

  it('parallel transitions: exactly one succeeds and exactly one event row is added', async () => {
    const { reporter, actors } = await makeActors();
    const incident = await makeIncident({ created_by: reporter.id });
    const before = await readState(incident.id);

    const results = await Promise.allSettled([
      transition(incident.id, 'acknowledge', actors.warden, { expectedVersion: incident.version }),
      transition(incident.id, 'acknowledge', actors.admin, { expectedVersion: incident.version }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });

    expect(await readState(incident.id)).toEqual({
      status: 'acknowledged',
      version: before.version + 1,
      event_count: 1,
    });
  }, 60_000);

  it('reopen after 7 days: rejected, unchanged, and no new event', async () => {
    const { reporter, actors } = await makeActors();
    const incident = await makeIncident({ created_by: reporter.id }, { status: 'closed_unverified' });

    await pool.query(
      `insert into incident_events (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, reason, created_at)
       values ($1, null, 'system', 'System', 'timeout', 'awaiting_confirmation', 'closed_unverified', null, now() - interval '8 days')`,
      [incident.id],
    );
    const before = await readState(incident.id);

    await expect(
      transition(incident.id, 'reopen', actors.resident, { reason: 'Too late' }),
    ).rejects.toMatchObject({ status: 422, code: 'REOPEN_WINDOW_EXPIRED' });

    await expectUnchanged(incident.id, before);
    expect(await events(incident.id)).toHaveLength(1);
  }, 30_000);

  it('reopen uses the latest event that moved the incident to closed_unverified', async () => {
    const { reporter, actors } = await makeActors();
    const incident = await makeIncident({ created_by: reporter.id }, { status: 'closed_unverified' });

    await pool.query(
      `insert into incident_events (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, reason, created_at)
       values ($1, null, 'system', 'System', 'timeout', 'awaiting_confirmation', 'closed_unverified', null, now() - interval '8 days'),
              ($1, null, 'system', 'System', 'admin_close', 'awaiting_confirmation', 'closed_unverified', null, now() - interval '1 day')`,
      [incident.id],
    );

    const row = await transition(incident.id, 'reopen', actors.resident, { reason: 'Still broken' });
    expect(row.status).toBe('reopened');
  }, 30_000);

  it('incident_events is append-only: UPDATE and DELETE raise an error', async () => {
    const { reporter, actors } = await makeActors();
    const incident = await makeIncident({ created_by: reporter.id });
    await transition(incident.id, 'acknowledge', actors.warden);

    const { rows } = await pool.query<{ id: string }>(
      'select id from incident_events where incident_id = $1',
      [incident.id],
    );
    const eventId = rows[0]?.id;
    expect(eventId).toBeDefined();

    await expect(
      pool.query('update incident_events set reason = $2 where id = $1', [eventId, 'changed']),
    ).rejects.toThrow(/append-only/i);
    await expect(pool.query('delete from incident_events where id = $1', [eventId])).rejects.toThrow(
      /append-only/i,
    );

    const after = await pool.query('select reason from incident_events where id = $1', [eventId]);
    expect(after.rowCount).toBe(1);
    expect(after.rows[0]?.reason).toBeNull();
  });
});
