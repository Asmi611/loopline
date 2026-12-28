import { createHash, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool, withTx } from '../../src/core/db.js';
import { events } from '../../src/core/events.js';
import { applyTransition } from '../../src/core/stateMachine.js';
import {
  asUser,
  makeAssignment,
  makeIncident,
  makeLocation,
  makeUser,
  resetDb,
} from '../factories.js';
import type { TestUser } from '../factories.js';

const TIMEOUT = 30_000;

const transitioned: string[] = [];
events.on('incident.transitioned', (payload) => {
  transitioned.push(payload.incidentId);
});

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

function futureIso(hours = 24): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

function pastIso(hours = 1): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function extractToken(workerUrl: string): string {
  const idx = workerUrl.indexOf('#');
  return idx >= 0 ? workerUrl.slice(idx + 1) : '';
}

async function readIncident(incidentId: string) {
  const { rows } = await pool.query<{
    status: string;
    version: number;
    updated_at: Date;
    due_at: Date | null;
    review_at: Date | null;
  }>('select status, version, updated_at, due_at, review_at from incidents where id = $1', [
    incidentId,
  ]);
  return rows[0];
}

async function eventRows(incidentId: string) {
  const { rows } = await pool.query<{
    action: string;
    old_state: string | null;
    new_state: string | null;
    actor_id: string | null;
    actor_role: string;
    actor_label: string;
    reason: string | null;
  }>(
    `select action, old_state, new_state, actor_id, actor_role, actor_label, reason
     from incident_events where incident_id = $1 order by id asc`,
    [incidentId],
  );
  return rows;
}

describe('assignment and secure worker link API', () => {
  beforeEach(async () => {
    await resetDb();
    transitioned.length = 0;
  }, 60_000);

  describe('POST /api/staff/incidents/:id/assign and revoke-link', () => {
    it(
      'returns 401 without a session and 403 for residents on assign and revoke-link',
      async () => {
        const resident = await makeUser('resident');
        const incident = await makeIncident({ created_by: resident.id }, { status: 'open' });
        const dueAt = futureIso(24);

        expect(
          (
            await request(app)
              .post(`/api/staff/incidents/${incident.id}/assign`)
              .send({ version: incident.version, workerName: 'Ravi Plumber', dueAt })
          ).status,
        ).toBe(401);
        expect(
          (await request(app).post(`/api/staff/incidents/${incident.id}/revoke-link`)).status,
        ).toBe(401);

        const residentAssign = await agentFor(resident)
          .post(`/api/staff/incidents/${incident.id}/assign`)
          .send({ version: incident.version, workerName: 'Ravi Plumber', dueAt });
        expect(residentAssign.status).toBe(403);
        expect(residentAssign.body.error.code).toBe('FORBIDDEN');

        const residentRevoke = await agentFor(resident).post(
          `/api/staff/incidents/${incident.id}/revoke-link`,
        );
        expect(residentRevoke.status).toBe(403);
        expect(residentRevoke.body.error.code).toBe('FORBIDDEN');

        expect(await eventRows(incident.id)).toEqual([]);
        expect(transitioned).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'stores only SHA-256 of 32 random bytes, never the raw token, and respects WORKER_LINK_HOURS',
      async () => {
        const prevHours = process.env.WORKER_LINK_HOURS;
        const prevAppUrl = process.env.APP_URL;
        process.env.WORKER_LINK_HOURS = '12';
        process.env.APP_URL = 'https://loopline.example/';

        try {
          const warden = await makeUser('warden', { name: 'Warden One' });
          const incident = await makeIncident({}, { status: 'open' });
          const dueAt = futureIso(24);

          const beforeAssign = Date.now();
          const res = await agentFor(warden)
            .post(`/api/staff/incidents/${incident.id}/assign`)
            .send({ version: incident.version, workerName: 'Ravi Plumber', dueAt });
          const afterAssign = Date.now();

          expect(res.status).toBe(200);
          expect(res.body.incident.status).toBe('assigned');
          expect(res.body.incident.workerName).toBe('Ravi Plumber');
          expect(res.body.incident.version).toBe(incident.version + 1);
          expect(transitioned).toEqual([incident.id]);

          const workerUrl = String(res.body.workerUrl ?? '');
          const token = extractToken(workerUrl);

          // Assert via booleans so raw token and workerUrl are never printed on failure.
          expect(workerUrl.startsWith('https://loopline.example/w#')).toBe(true);
          expect(token.length).toBeGreaterThanOrEqual(43);
          expect(/^[A-Za-z0-9_-]+$/.test(token)).toBe(true);

          const assignments = await pool.query<{
            token_hash: string;
            worker_name: string;
            expires_at: Date;
            revoked_at: Date | null;
          }>(
            'select token_hash, worker_name, expires_at, revoked_at from assignments where incident_id = $1',
            [incident.id],
          );
          expect(assignments.rows).toHaveLength(1);
          const row = assignments.rows[0]!;
          expect(row.worker_name).toBe('Ravi Plumber');
          expect(row.revoked_at).toBeNull();
          expect(row.token_hash === token).toBe(false);
          expect(row.token_hash === sha256Hex(token)).toBe(true);

          // Allow slight DB/local clock skew around 12 hours.
          const expiresMs = row.expires_at.getTime();
          expect(expiresMs).toBeGreaterThan(beforeAssign + 11.5 * 60 * 60 * 1000);
          expect(expiresMs).toBeLessThan(afterAssign + 12.5 * 60 * 60 * 1000);

          const allTablesContainToken = await pool.query<{ found: boolean }>(
            `select exists (
               select 1 from assignments where token_hash = $1 or worker_name like '%' || $1 || '%'
               union all
               select 1 from incident_events where actor_label like '%' || $1 || '%' or coalesce(reason, '') like '%' || $1 || '%'
               union all
               select 1 from notifications where body like '%' || $1 || '%'
             ) as found`,
            [token],
          );
          expect(allTablesContainToken.rows[0]?.found).toBe(false);
        } finally {
          if (prevHours === undefined) delete process.env.WORKER_LINK_HOURS;
          else process.env.WORKER_LINK_HOURS = prevHours;
          if (prevAppUrl === undefined) delete process.env.APP_URL;
          else process.env.APP_URL = prevAppUrl;
        }
      },
      TIMEOUT,
    );

    it(
      'allows admin to assign and revoke, validates future dueAt, stale version, and ids',
      async () => {
        const admin = await makeUser('admin', { name: 'Admin One' });
        const incident = await makeIncident({}, { status: 'open' });

        // Past dueAt and malformed dueAt -> 422.
        for (const badDue of [pastIso(1), 'not-a-date']) {
          const res = await agentFor(admin)
            .post(`/api/staff/incidents/${incident.id}/assign`)
            .send({ version: incident.version, workerName: 'Ravi', dueAt: badDue });
          expect(res.status).toBe(422);
          expect(res.body.error.code).toBe('VALIDATION');
        }

        // Malformed and unknown incident ids -> 404.
        expect(
          (
            await agentFor(admin)
              .post('/api/staff/incidents/not-a-uuid/assign')
              .send({ version: 1, workerName: 'Ravi', dueAt: futureIso(24) })
          ).status,
        ).toBe(404);
        expect(
          (await agentFor(admin).post(`/api/staff/incidents/${randomUUID()}/revoke-link`)).status,
        ).toBe(404);

        // Stale version -> 409.
        const stale = await agentFor(admin)
          .post(`/api/staff/incidents/${incident.id}/assign`)
          .send({ version: incident.version + 5, workerName: 'Ravi', dueAt: futureIso(24) });
        expect(stale.status).toBe(409);
        expect(stale.body.error.code).toBe('VERSION_CONFLICT');

        // Admin assign succeeds.
        const assigned = await agentFor(admin)
          .post(`/api/staff/incidents/${incident.id}/assign`)
          .send({ version: incident.version, workerName: 'Ravi', dueAt: futureIso(24) });
        expect(assigned.status).toBe(200);
        const token = extractToken(String(assigned.body.workerUrl ?? ''));
        expect(token.length).toBeGreaterThan(0);

        // Admin revoke succeeds and is idempotent.
        const revoke1 = await agentFor(admin).post(
          `/api/staff/incidents/${incident.id}/revoke-link`,
        );
        expect(revoke1.status).toBe(200);
        expect(revoke1.body).toEqual({ ok: true, revokedCount: 1 });

        const revoke2 = await agentFor(admin).post(
          `/api/staff/incidents/${incident.id}/revoke-link`,
        );
        expect(revoke2.status).toBe(200);
        expect(revoke2.body).toEqual({ ok: true, revokedCount: 0 });

        // Revoked link is refused on GET.
        const workerRes = await request(app).get('/api/worker/task').set('X-Worker-Token', token);
        expect(workerRes.status).toBe(404);
      },
      TIMEOUT,
    );
  });

  describe('worker link security and lifecycle', () => {
    it(
      'returns the exact same 404 for missing, invalid, expired, and revoked tokens on GET and POST',
      async () => {
        const incident = await makeIncident({}, { status: 'assigned' });
        const expired = await makeAssignment(incident.id, {
          expiresAt: new Date(Date.now() - 60_000),
        });
        const revoked = await makeAssignment(incident.id);
        await pool.query('update assignments set revoked_at = now() where id = $1', [revoked.id]);

        const cases: Array<{ label: string; token?: string }> = [
          { label: 'missing' },
          { label: 'invalid', token: 'unknown-synthetic-token-value' },
          { label: 'expired', token: expired.token },
          { label: 'revoked', token: revoked.token },
        ];

        const payloads: Array<{ status: number; body: unknown }> = [];
        for (const item of cases) {
          const getReq = request(app).get('/api/worker/task');
          const postReq = request(app)
            .post('/api/worker/task/action')
            .send({ action: 'start', version: incident.version });

          if (item.token) {
            getReq.set('X-Worker-Token', item.token);
            postReq.set('X-Worker-Token', item.token);
          }

          const getRes = await getReq;
          const postRes = await postReq;

          expect(getRes.status).toBe(404);
          expect(postRes.status).toBe(404);
          payloads.push({ status: getRes.status, body: getRes.body });
          payloads.push({ status: postRes.status, body: postRes.body });
        }

        const baseline = payloads[0];
        for (const entry of payloads) {
          expect(entry).toEqual(baseline);
        }
        expect(await eventRows(incident.id)).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'kills the old link when reassigned',
      async () => {
        const warden = await makeUser('warden');
        const incident = await makeIncident({}, { status: 'open' });

        const first = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/assign`)
          .send({ version: incident.version, workerName: 'Worker One', dueAt: futureIso(24) });
        expect(first.status).toBe(200);
        const oldToken = extractToken(String(first.body.workerUrl ?? ''));

        const second = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/assign`)
          .send({
            version: first.body.incident.version,
            workerName: 'Worker Two',
            dueAt: futureIso(48),
          });
        expect(second.status).toBe(200);
        const newToken = extractToken(String(second.body.workerUrl ?? ''));

        const oldRes = await request(app).get('/api/worker/task').set('X-Worker-Token', oldToken);
        expect(oldRes.status).toBe(404);

        const newRes = await request(app).get('/api/worker/task').set('X-Worker-Token', newToken);
        expect(newRes.status).toBe(200);
        expect(newRes.body.status).toBe('assigned');

        const oldRow = await pool.query<{ revoked_at: Date | null }>(
          'select revoked_at from assignments where token_hash = $1',
          [sha256Hex(oldToken)],
        );
        expect(oldRow.rows[0]?.revoked_at).not.toBeNull();
      },
      TIMEOUT,
    );

    it(
      'prevents token for ticket A from changing ticket B',
      async () => {
        const warden = await makeUser('warden');
        const incidentA = await makeIncident({}, { status: 'assigned' });
        const assignmentA = await makeAssignment(incidentA.id, {
          workerName: 'Worker A',
          createdBy: warden.id,
        });

        const incidentB = await makeIncident({}, { status: 'open' });
        await withTx(async (client) => {
          await applyTransition(client, {
            incidentId: incidentB.id,
            action: 'acknowledge',
            actor: { id: warden.id, role: 'warden', label: warden.name },
            expectedVersion: incidentB.version,
          });
          await applyTransition(client, {
            incidentId: incidentB.id,
            action: 'assign',
            actor: { id: warden.id, role: 'warden', label: warden.name },
            meta: { workerName: 'Worker B', dueAt: futureIso(24) },
          });
        });
        const beforeB = await readIncident(incidentB.id);
        const beforeEventsB = await eventRows(incidentB.id);

        const res = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignmentA.token)
          .send({ incidentId: incidentB.id, action: 'start', version: beforeB!.version });

        expect(res.status).toBe(409);
        expect(await readIncident(incidentB.id)).toMatchObject({
          status: beforeB!.status,
          version: beforeB!.version,
        });
        expect(await eventRows(incidentB.id)).toEqual(beforeEventsB);
        expect(await eventRows(incidentA.id)).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'GET returns only minimal fields, sets first_opened_at once, and leaves status and events unchanged',
      async () => {
        const reporter = await makeUser('resident', { name: 'Secret Reporter' });
        const supporter = await makeUser('resident', { name: 'Secret Supporter' });
        const location = await makeLocation({ block: 'Block A', floor: '2', room: '204' });
        const dueAt = futureIso(24);
        const incident = await makeIncident(
          {
            created_by: reporter.id,
            location_id: location.id,
            category: 'plumbing',
            severity: 'high',
            description: 'Leaking pipe under sink',
            due_at: dueAt,
          },
          { status: 'assigned' },
        );
        await pool.query(
          'insert into incident_supporters (incident_id, user_id) values ($1, $2)',
          [incident.id, supporter.id],
        );
        const assignment = await makeAssignment(incident.id, { workerName: 'Ravi Plumber' });
        const before = await readIncident(incident.id);

        const firstGet = await request(app)
          .get('/api/worker/task')
          .set('X-Worker-Token', assignment.token);
        expect(firstGet.status).toBe(200);
        expect(Object.keys(firstGet.body).sort()).toEqual([
          'block',
          'category',
          'code',
          'description',
          'due',
          'floor',
          'room',
          'severity',
          'status',
          'version',
        ]);
        expect(firstGet.body).toEqual({
          code: incident.code,
          category: 'plumbing',
          severity: 'high',
          description: 'Leaking pipe under sink',
          block: 'Block A',
          floor: '2',
          room: '204',
          status: 'assigned',
          version: incident.version,
          due: before!.due_at!.toISOString(),
        });

        const openedAfterFirst = await pool.query<{ first_opened_at: Date | null }>(
          'select first_opened_at from assignments where id = $1',
          [assignment.id],
        );
        expect(openedAfterFirst.rows[0]?.first_opened_at).not.toBeNull();

        const secondGet = await request(app)
          .get('/api/worker/task')
          .set('X-Worker-Token', assignment.token);
        expect(secondGet.status).toBe(200);

        const openedAfterSecond = await pool.query<{ first_opened_at: Date | null }>(
          'select first_opened_at from assignments where id = $1',
          [assignment.id],
        );
        expect(openedAfterSecond.rows[0]?.first_opened_at?.toISOString()).toBe(
          openedAfterFirst.rows[0]?.first_opened_at?.toISOString(),
        );

        const after = await readIncident(incident.id);
        expect(after?.status).toBe('assigned');
        expect(after?.version).toBe(before?.version);
        expect(after?.updated_at.toISOString()).toBe(before?.updated_at.toISOString());
        expect(await eventRows(incident.id)).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'runs start -> need_part -> done as worker, validates body, and rejects repeated done with 409',
      async () => {
        const reporter = await makeUser('resident');
        const incident = await makeIncident({ created_by: reporter.id }, { status: 'assigned' });
        const assignment = await makeAssignment(incident.id, { workerName: 'Ravi Plumber' });
        const reviewAt = futureIso(48);

        // Missing reason on need_part for a valid active token -> 422.
        const badBody = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignment.token)
          .send({ action: 'need_part', version: incident.version, reviewAt });
        expect(badBody.status).toBe(422);
        expect(badBody.body.error.code).toBe('VALIDATION');

        const startRes = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignment.token)
          .send({ action: 'start', version: incident.version });
        expect(startRes.status).toBe(200);
        expect(startRes.body.status).toBe('in_progress');

        const waitRes = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignment.token)
          .send({
            action: 'need_part',
            version: startRes.body.version,
            reason: 'Waiting for elbow pipe',
            reviewAt,
          });
        expect(waitRes.status).toBe(200);
        expect(waitRes.body.status).toBe('waiting');

        const doneRes = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignment.token)
          .send({ action: 'done', version: waitRes.body.version });
        expect(doneRes.status).toBe(200);
        expect(doneRes.body.status).toBe('awaiting_confirmation');

        // Repeated done with stale version -> 409.
        const repeatStale = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignment.token)
          .send({ action: 'done', version: waitRes.body.version });
        expect(repeatStale.status).toBe(409);
        expect(repeatStale.body.error.code).toBe('VERSION_CONFLICT');

        // Repeated done with fresh version -> 409 BAD_STATE.
        const repeatFresh = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignment.token)
          .send({ action: 'done', version: doneRes.body.version });
        expect(repeatFresh.status).toBe(409);
        expect(repeatFresh.body.error.code).toBe('BAD_STATE');

        const eventsList = await eventRows(incident.id);
        expect(eventsList).toHaveLength(3);
        expect(eventsList.map((e) => e.action)).toEqual(['start', 'need_part', 'done']);
        for (const ev of eventsList) {
          expect(ev.actor_id).toBeNull();
          expect(ev.actor_role).toBe('worker');
          expect(ev.actor_label).toBe('Ravi Plumber');
        }
        expect(transitioned).toEqual([incident.id, incident.id, incident.id]);

        const notes = await pool.query<{ recipient_id: string }>(
          'select recipient_id from notifications where incident_id = $1',
          [incident.id],
        );
        expect(notes.rows).toEqual([{ recipient_id: reporter.id }]);
      },
      TIMEOUT,
    );

    it(
      'refuses the old link after a ticket is reopened',
      async () => {
        const reporter = await makeUser('resident');
        const incident = await makeIncident(
          { created_by: reporter.id },
          { status: 'awaiting_confirmation' },
        );
        const assignment = await makeAssignment(incident.id, { workerName: 'Ravi Plumber' });

        await withTx(async (client) => {
          await applyTransition(client, {
            incidentId: incident.id,
            action: 'reopen',
            actor: { id: reporter.id, role: 'resident', label: reporter.name },
            expectedVersion: incident.version,
            reason: 'Still leaking',
          });
        });

        const getRes = await request(app)
          .get('/api/worker/task')
          .set('X-Worker-Token', assignment.token);
        expect(getRes.status).toBe(404);

        const postRes = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignment.token)
          .send({ action: 'start', version: incident.version + 1 });
        expect(postRes.status).toBe(404);
      },
      TIMEOUT,
    );
  });
});
