import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { events } from '../../src/core/events.js';
import { asUser, makeAssignment, makeIncident, makeUser, resetDb } from '../factories.js';
import type { TestUser } from '../factories.js';

const TIMEOUT = 30_000;

const transitioned: string[] = [];
events.on('incident.transitioned', (payload) => {
  transitioned.push(payload.incidentId);
});

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

function confirmRequest(user: TestUser, incidentId: string, body: Record<string, unknown>) {
  return agentFor(user).post(`/api/resolution/incidents/${incidentId}/confirm`).send(body);
}

function reopenRequest(user: TestUser, incidentId: string, body: Record<string, unknown>) {
  return agentFor(user).post(`/api/resolution/incidents/${incidentId}/reopen`).send(body);
}

async function addSupporter(incidentId: string, userId: string): Promise<void> {
  await pool.query(
    'insert into incident_supporters (incident_id, user_id) values ($1, $2)',
    [userId, incidentId],
  );
}

async function readIncident(incidentId: string) {
  const { rows } = await pool.query(
    'select status, version, reopen_count from incidents where id = $1',
    [incidentId],
  );
  return rows[0] as { status: string; version: number; reopen_count: number };
}

async function eventActions(incidentId: string): Promise<string[]> {
  const { rows } = await pool.query<{ action: string }>(
    'select action from incident_events where incident_id = $1 order by id',
    [incidentId],
  );
  return rows.map((row) => row.action);
}

describe('POST /api/resolution/incidents/:id/confirm', () => {
  beforeEach(async () => {
    await resetDb();
    transitioned.length = 0;
  }, 60_000);

  it(
    'lets the reporter confirm an awaiting incident',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });

      const res = await confirmRequest(reporter, incident.id, { version: incident.version });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('verified_closed');
      expect(res.body.version).toBe(incident.version + 1);
      expect(res.body.isReporter).toBe(true);
      expect(await eventActions(incident.id)).toEqual(['confirm']);
      expect(transitioned).toEqual([incident.id]);
    },
    TIMEOUT,
  );

  it(
    'rejects a non-reporter and a supporter with 403',
    async () => {
      const reporter = await makeUser('resident');
      const other = await makeUser('resident');
      const supporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });
      await addSupporter(incident.id, supporter.id);

      for (const user of [other, supporter]) {
        const res = await confirmRequest(user, incident.id, { version: incident.version });
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }

      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation', version: incident.version });
      expect(await eventActions(incident.id)).toEqual([]);
      expect(transitioned).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'rejects a warden and an admin role with 403',
    async () => {
      const reporter = await makeUser('resident');
      const warden = await makeUser('warden');
      const admin = await makeUser('admin');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });

      for (const staff of [warden, admin]) {
        const res = await confirmRequest(staff, incident.id, { version: incident.version });
        expect(res.status).toBe(403);
      }

      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation' });
    },
    TIMEOUT,
  );

  it(
    'rejects a stale version with 409 and changes nothing',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });

      const res = await confirmRequest(reporter, incident.id, { version: incident.version + 3 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('VERSION_CONFLICT');
      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation' });
      expect(await eventActions(incident.id)).toEqual([]);
      expect(transitioned).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'handles a double tap: one succeeds, one gets 409, one event row',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });

      const [first, second] = await Promise.all([
        confirmRequest(reporter, incident.id, { version: incident.version }),
        confirmRequest(reporter, incident.id, { version: incident.version }),
      ]);

      expect([first.status, second.status].sort()).toEqual([200, 409]);
      expect(await readIncident(incident.id)).toMatchObject({
        status: 'verified_closed',
        version: incident.version + 1,
      });
      expect(await eventActions(incident.id)).toEqual(['confirm']);
      expect(transitioned).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    'rejects confirm in the wrong state with 409 BAD_STATE',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'assigned' });

      const res = await confirmRequest(reporter, incident.id, { version: incident.version });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('BAD_STATE');
    },
    TIMEOUT,
  );

  it(
    'requires a session and a valid version',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });

      const noSession = await request(app)
        .post(`/api/resolution/incidents/${incident.id}/confirm`)
        .send({ version: incident.version });
      expect(noSession.status).toBe(401);

      const badBody = await confirmRequest(reporter, incident.id, { version: 'one' });
      expect(badBody.status).toBe(422);
      expect(badBody.body.error.code).toBe('VALIDATION');
    },
    TIMEOUT,
  );
});

describe('POST /api/resolution/incidents/:id/reopen', () => {
  beforeEach(async () => {
    await resetDb();
    transitioned.length = 0;
  }, 60_000);

  it(
    'reopens an awaiting incident, adds 1 to reopen_count, revokes the old link and notifies the owner',
    async () => {
      const reporter = await makeUser('resident');
      const warden = await makeUser('warden');
      const incident = await makeIncident(
        { created_by: reporter.id, owner_id: warden.id },
        { status: 'awaiting_confirmation' },
      );
      const link = await makeAssignment(incident.id, { workerName: 'Ravi' });

      const res = await reopenRequest(reporter, incident.id, {
        version: incident.version,
        reason: 'The tap still drips',
      });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('reopened');
      expect(res.body.reopenCount).toBe(1);
      expect(await eventActions(incident.id)).toEqual(['reopen']);
      expect(transitioned).toEqual([incident.id]);

      const assignment = await pool.query('select revoked_at from assignments where id = $1', [link.id]);
      expect(assignment.rows[0]?.revoked_at).not.toBeNull();

      const notes = await pool.query(
        'select recipient_id, idempotency_key from notifications where incident_id = $1',
        [incident.id],
      );
      expect(notes.rowCount).toBe(1);
      expect(notes.rows[0]?.recipient_id).toBe(warden.id);
      expect(notes.rows[0]?.idempotency_key).toBe(`reopen:${incident.id}:1`);
    },
    TIMEOUT,
  );

  it(
    'reopen with no owner still succeeds and writes no notification',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });

      const res = await reopenRequest(reporter, incident.id, {
        version: incident.version,
        reason: 'Still broken',
      });

      expect(res.status).toBe(200);
      const notes = await pool.query('select 1 from notifications where incident_id = $1', [incident.id]);
      expect(notes.rowCount).toBe(0);
    },
    TIMEOUT,
  );

  it(
    'requires a reason: 422 and no change',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });

      for (const body of [
        { version: incident.version },
        { version: incident.version, reason: '   ' },
        { version: incident.version, reason: 'has\u0000nul' },
      ]) {
        const res = await reopenRequest(reporter, incident.id, body);
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION');
      }

      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation', reopen_count: 0 });
      expect(await eventActions(incident.id)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'rejects a non-reporter and a supporter with 403',
    async () => {
      const reporter = await makeUser('resident');
      const other = await makeUser('resident');
      const supporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });
      await addSupporter(incident.id, supporter.id);

      for (const user of [other, supporter]) {
        const res = await reopenRequest(user, incident.id, {
          version: incident.version,
          reason: 'Not my ticket',
        });
        expect(res.status).toBe(403);
      }

      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation', reopen_count: 0 });
    },
    TIMEOUT,
  );

  it(
    'reopen count goes up on each reopen; a double tap adds one only',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident(
        { created_by: reporter.id },
        { status: 'awaiting_confirmation' },
      );

      const [a, b] = await Promise.all([
        reopenRequest(reporter, incident.id, { version: incident.version, reason: 'Still broken' }),
        reopenRequest(reporter, incident.id, { version: incident.version, reason: 'Still broken' }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);

      const afterFirst = await readIncident(incident.id);
      expect(afterFirst).toMatchObject({ status: 'reopened', reopen_count: 1 });
      expect(await eventActions(incident.id)).toEqual(['reopen']);
      expect(transitioned).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    'reopen from closed_unverified works inside 7 days and fails after 7 days',
    async () => {
      const reporter = await makeUser('resident');
      const recent = await makeIncident({ created_by: reporter.id }, { status: 'closed_unverified' });
      const old = await makeIncident({ created_by: reporter.id }, { status: 'closed_unverified' });

      const recentRes = await reopenRequest(reporter, recent.id, {
        version: recent.version,
        reason: 'Still broken',
      });
      expect(recentRes.status).toBe(200);
      expect(recentRes.body.status).toBe('reopened');

      await pool.query(
        `insert into incident_events (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, reason, created_at)
         values ($1, null, 'system', 'System', 'timeout', 'awaiting_confirmation', 'closed_unverified', null, now() - interval '8 days')`,
        [old.id],
      );

      const oldRes = await reopenRequest(reporter, old.id, {
        version: old.version,
        reason: 'Too late',
      });
      expect(oldRes.status).toBe(422);
      expect(oldRes.body.error.code).toBe('REOPEN_WINDOW_EXPIRED');
      expect(await readIncident(old.id)).toMatchObject({ status: 'closed_unverified', reopen_count: 0 });
      expect(transitioned).toEqual([recent.id]);
    },
    TIMEOUT,
  );

  it(
    'rejects a stale version and a closed state with 409',
    async () => {
      const reporter = await makeUser('resident');
      const awaiting = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });
      const closed = await makeIncident({ created_by: reporter.id }, { status: 'verified_closed' });

      const stale = await reopenRequest(reporter, awaiting.id, {
        version: awaiting.version + 2,
        reason: 'Still broken',
      });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');

      const wrongState = await reopenRequest(reporter, closed.id, {
        version: closed.version,
        reason: 'Still broken',
      });
      expect(wrongState.status).toBe(409);
      expect(wrongState.body.error.code).toBe('BAD_STATE');
    },
    TIMEOUT,
  );
});
