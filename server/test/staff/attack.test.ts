import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { events } from '../../src/core/events.js';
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
    owner_id: string | null;
    due_at: Date | null;
    review_at: Date | null;
    created_by: string;
    reopen_count: number;
    flagged: boolean;
  }>(
    `select status, version, owner_id, due_at, review_at, created_by, reopen_count, flagged
     from incidents where id = $1`,
    [incidentId],
  );
  return rows[0];
}

async function readAssignment(assignmentId: string) {
  const { rows } = await pool.query<{
    worker_name: string;
    expires_at: Date;
    revoked_at: Date | null;
  }>('select worker_name, expires_at, revoked_at from assignments where id = $1', [assignmentId]);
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

describe('D3-07 attack pass on staff and worker APIs', () => {
  beforeEach(async () => {
    await resetDb();
    transitioned.length = 0;
  }, 60_000);

  describe('attacker with one valid worker link', () => {
    it(
      'cannot mutate or read another ticket even when both tickets share the same version',
      async () => {
        const warden = await makeUser('warden');
        const locB = await makeLocation({ block: 'Block B', floor: '3', room: '309' });
        const incidentA = await makeIncident(
          { description: 'Ticket A synthetic tap', owner_id: warden.id, due_at: futureIso(24) },
          { status: 'assigned' },
        );
        const assignmentA = await makeAssignment(incidentA.id, {
          workerName: 'Worker A',
          createdBy: warden.id,
        });

        const incidentB = await makeIncident(
          {
            description: 'Ticket B secret electrical fault',
            location_id: locB.id,
            owner_id: warden.id,
            due_at: futureIso(48),
          },
          { status: 'assigned' },
        );
        await makeAssignment(incidentB.id, {
          workerName: 'Worker B',
          createdBy: warden.id,
        });

        expect(incidentA.version).toBe(incidentB.version);
        const beforeB = await readIncident(incidentB.id);

        // Worker req 1/15.
        const res = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignmentA.token)
          .send({ incidentId: incidentB.id, action: 'start', version: incidentA.version });

        expect(await readIncident(incidentB.id)).toEqual(beforeB);
        expect(await eventRows(incidentB.id)).toEqual([]);
        expect(res.body.code).toBe(incidentA.code);
        expect(res.body.description).toBe('Ticket A synthetic tap');
        expect(res.body.room).toBeNull();
        expect(res.body.code).not.toBe(incidentB.code);
      },
      TIMEOUT,
    );

    it(
      'strips extra privileged fields on POST /api/worker/task/action',
      async () => {
        const admin = await makeUser('admin', { name: 'Real Admin' });
        const warden = await makeUser('warden', { name: 'Real Warden' });
        const reporter = await makeUser('resident', { name: 'Real Reporter' });
        const dueAt = futureIso(24);
        const incident = await makeIncident(
          {
            created_by: reporter.id,
            owner_id: warden.id,
            due_at: dueAt,
            reopen_count: 1,
            flagged: true,
          },
          { status: 'assigned' },
        );
        const assignment = await makeAssignment(incident.id, {
          workerName: 'Ravi Plumber',
          createdBy: warden.id,
        });

        const beforeIncident = await readIncident(incident.id);
        const beforeAssignment = await readAssignment(assignment.id);

        // Worker req 2/15.
        const res = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', assignment.token)
          .send({
            action: 'start',
            version: incident.version,
            status: 'verified_closed',
            role: 'admin',
            actorRole: 'admin',
            actorId: admin.id,
            actorLabel: 'Spoofed Admin',
            ownerId: admin.id,
            reopenCount: 0,
            flagged: false,
            workerName: 'Spoofed Worker',
            createdBy: admin.id,
            dueAt: futureIso(999),
            expiresAt: futureIso(999),
            revokedAt: null,
          });

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('in_progress');

        const afterIncident = await readIncident(incident.id);
        expect(afterIncident).toMatchObject({
          status: 'in_progress',
          version: incident.version + 1,
          owner_id: warden.id,
          created_by: reporter.id,
          reopen_count: 1,
          flagged: true,
        });
        expect(afterIncident?.due_at?.toISOString()).toBe(beforeIncident?.due_at?.toISOString());

        const afterAssignment = await readAssignment(assignment.id);
        expect(afterAssignment?.worker_name).toBe('Ravi Plumber');
        expect(afterAssignment?.expires_at.toISOString()).toBe(
          beforeAssignment?.expires_at.toISOString(),
        );
        expect(afterAssignment?.revoked_at).toBeNull();

        expect(await eventRows(incident.id)).toEqual([
          {
            action: 'start',
            old_state: 'assigned',
            new_state: 'in_progress',
            actor_id: null,
            actor_role: 'worker',
            actor_label: 'Ravi Plumber',
            reason: null,
          },
        ]);
      },
      TIMEOUT,
    );

    it(
      'rejects forbidden state-machine actions sent with a valid worker token',
      async () => {
        const incident = await makeIncident({}, { status: 'assigned' });
        const assignment = await makeAssignment(incident.id, { workerName: 'Ravi Plumber' });
        const before = await readIncident(incident.id);

        // Worker reqs 3-5/15.
        for (const payload of [
          { action: 'confirm', version: incident.version },
          { action: 'admin_close', version: incident.version, reason: 'Try close' },
          { action: 'reopen', version: incident.version, reason: 'Try reopen' },
        ]) {
          const res = await request(app)
            .post('/api/worker/task/action')
            .set('X-Worker-Token', assignment.token)
            .send(payload);
          expect(res.status).toBe(422);
          expect(res.body.error.code).toBe('VALIDATION');
        }

        expect(await readIncident(incident.id)).toEqual(before);
        expect(await eventRows(incident.id)).toEqual([]);
        expect(transitioned).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'rejects start and need_part after done and rejects actions on verified_closed',
      async () => {
        const awaiting = await makeIncident({}, { status: 'awaiting_confirmation' });
        const awaitingAssignment = await makeAssignment(awaiting.id, {
          workerName: 'Worker Done',
        });
        const closed = await makeIncident({}, { status: 'verified_closed' });
        const closedAssignment = await makeAssignment(closed.id, {
          workerName: 'Worker Closed',
        });
        const reviewAt = futureIso(48);

        // Worker reqs 6-8/15.
        const startAfterDone = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', awaitingAssignment.token)
          .send({ action: 'start', version: awaiting.version });
        expect(startAfterDone.status).toBe(409);
        expect(startAfterDone.body.error.code).toBe('BAD_STATE');

        const needPartAfterDone = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', awaitingAssignment.token)
          .send({
            action: 'need_part',
            version: awaiting.version,
            reason: 'Late part',
            reviewAt,
          });
        expect(needPartAfterDone.status).toBe(409);
        expect(needPartAfterDone.body.error.code).toBe('BAD_STATE');

        const startAfterClosed = await request(app)
          .post('/api/worker/task/action')
          .set('X-Worker-Token', closedAssignment.token)
          .send({ action: 'start', version: closed.version });
        expect(startAfterClosed.status).toBe(409);
        expect(startAfterClosed.body.error.code).toBe('BAD_STATE');

        expect((await readIncident(awaiting.id))?.review_at).toBeNull();
        expect(await eventRows(awaiting.id)).toEqual([]);
        expect(await eventRows(closed.id)).toEqual([]);
        expect(transitioned).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'returns identical 404 for hashed, truncated, SQLi, padded, and misplaced tokens',
      async () => {
        const incident = await makeIncident({}, { status: 'assigned' });
        const assignment = await makeAssignment(incident.id, { workerName: 'Ravi Plumber' });
        const tokenHash = sha256Hex(assignment.token);

        const expectedError = {
          error: {
            code: 'NOT_FOUND',
            message: 'This link is invalid or has expired.',
          },
        };

        // Worker reqs 9-15/15.
        const attempts = [
          // Stored SHA-256 hash presented as raw token.
          request(app)
            .get('/api/worker/task')
            .set('X-Worker-Token', tokenHash),
          // Truncated prefix.
          request(app)
            .get('/api/worker/task')
            .set('X-Worker-Token', assignment.token.slice(0, 16)),
          // SQLi suffix.
          request(app)
            .get('/api/worker/task')
            .set('X-Worker-Token', `${assignment.token}' OR '1'='1`),
          // Extra character appended.
          request(app)
            .get('/api/worker/task')
            .set('X-Worker-Token', `${assignment.token}x`),
          // Wrong transport: query string.
          request(app).get(`/api/worker/task?token=${encodeURIComponent(assignment.token)}`),
          // Wrong transport: Authorization Bearer.
          request(app)
            .get('/api/worker/task')
            .set('Authorization', `Bearer ${assignment.token}`),
          // Wrong transport: JSON body.
          request(app)
            .post('/api/worker/task/action')
            .send({ token: assignment.token, action: 'start', version: incident.version }),
        ];

        for (const reqPromise of attempts) {
          const res = await reqPromise;
          expect(res.status).toBe(404);
          expect(res.body).toEqual(expectedError);
        }

        expect(await readIncident(incident.id)).toMatchObject({
          status: 'assigned',
          version: incident.version,
        });
        expect(await eventRows(incident.id)).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'returns 401 on every /api/staff endpoint when only X-Worker-Token is sent',
      async () => {
        const incident = await makeIncident({}, { status: 'open' });
        const assignment = await makeAssignment(incident.id, { workerName: 'Ravi Plumber' });
        const dueAt = futureIso(24);

        const responses = [
          await request(app).get('/api/staff/queue').set('X-Worker-Token', assignment.token),
          await request(app)
            .post(`/api/staff/incidents/${incident.id}/acknowledge`)
            .set('X-Worker-Token', assignment.token)
            .send({ version: incident.version }),
          await request(app)
            .post(`/api/staff/incidents/${incident.id}/assign`)
            .set('X-Worker-Token', assignment.token)
            .send({ version: incident.version, workerName: 'Evil', dueAt }),
          await request(app)
            .post(`/api/staff/incidents/${incident.id}/revoke-link`)
            .set('X-Worker-Token', assignment.token),
          await request(app)
            .post(`/api/staff/incidents/${incident.id}/status`)
            .set('X-Worker-Token', assignment.token)
            .send({ version: incident.version, action: 'start' }),
        ];

        for (const res of responses) {
          expect(res.status).toBe(401);
          expect(res.body.error.code).toBe('UNAUTHENTICATED');
        }

        expect((await readAssignment(assignment.id))?.revoked_at).toBeNull();
        expect(await eventRows(incident.id)).toEqual([]);
        expect(transitioned).toEqual([]);
      },
      TIMEOUT,
    );
  });

  describe('attacker as a resident against every /api/staff endpoint', () => {
    it(
      'blocks resident (reporter and non-reporter, even with X-Worker-Token) with 403 and zero mutations',
      async () => {
        const reporter = await makeUser('resident', { name: 'Reporter' });
        const otherResident = await makeUser('resident', { name: 'Other Resident' });
        const warden = await makeUser('warden');
        const incident = await makeIncident(
          { created_by: reporter.id, owner_id: warden.id, due_at: futureIso(24) },
          { status: 'assigned' },
        );
        const assignment = await makeAssignment(incident.id, {
          workerName: 'Ravi Plumber',
          createdBy: warden.id,
        });
        const before = await readIncident(incident.id);
        const dueAt = futureIso(48);

        for (const attacker of [reporter, otherResident]) {
          const queueRes = await agentFor(attacker)
            .get('/api/staff/queue?status=assigned&category=plumbing')
            .set('X-Worker-Token', assignment.token);
          expect(queueRes.status).toBe(403);
          expect(queueRes.body.error.code).toBe('FORBIDDEN');

          const ackRes = await agentFor(attacker)
            .post(`/api/staff/incidents/${incident.id}/acknowledge`)
            .set('X-Worker-Token', assignment.token)
            .send({ version: incident.version, role: 'warden', ownerId: attacker.id });
          expect(ackRes.status).toBe(403);
          expect(ackRes.body.error.code).toBe('FORBIDDEN');

          const assignRes = await agentFor(attacker)
            .post(`/api/staff/incidents/${incident.id}/assign`)
            .set('X-Worker-Token', assignment.token)
            .send({
              version: incident.version,
              workerName: 'Attacker Friend',
              dueAt,
              role: 'warden',
              ownerId: attacker.id,
            });
          expect(assignRes.status).toBe(403);
          expect(assignRes.body.error.code).toBe('FORBIDDEN');

          const revokeRes = await agentFor(attacker)
            .post(`/api/staff/incidents/${incident.id}/revoke-link`)
            .set('X-Worker-Token', assignment.token);
          expect(revokeRes.status).toBe(403);
          expect(revokeRes.body.error.code).toBe('FORBIDDEN');

          for (const action of ['start', 'need_part', 'done', 'confirm']) {
            const statusRes = await agentFor(attacker)
              .post(`/api/staff/incidents/${incident.id}/status`)
              .set('X-Worker-Token', assignment.token)
              .send({
                version: incident.version,
                action,
                role: 'warden',
                reason: 'Bypass attempt',
                reviewAt: futureIso(24),
              });
            expect(statusRes.status).toBe(403);
            expect(statusRes.body.error.code).toBe('FORBIDDEN');
          }
        }

        expect(await readIncident(incident.id)).toEqual(before);
        expect((await readAssignment(assignment.id))?.revoked_at).toBeNull();
        const countRes = await pool.query<{ cnt: string }>(
          'select count(*)::text as cnt from assignments where incident_id = $1',
          [incident.id],
        );
        expect(countRes.rows[0]?.cnt).toBe('1');
        expect(await eventRows(incident.id)).toEqual([]);
        expect(transitioned).toEqual([]);
      },
      TIMEOUT,
    );
  });

  describe('staff endpoint validation and state-guard gaps', () => {
    it(
      'rejects array query parameters on GET /api/staff/queue with 422',
      async () => {
        const warden = await makeUser('warden');
        const res = await agentFor(warden).get(
          '/api/staff/queue?status=open&status=verified_closed',
        );
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION');
      },
      TIMEOUT,
    );

    it(
      'refuses assign on awaiting_confirmation, verified_closed, and closed_unverified without creating assignments',
      async () => {
        const warden = await makeUser('warden');
        const dueAt = futureIso(24);

        for (const status of [
          'awaiting_confirmation',
          'verified_closed',
          'closed_unverified',
        ] as const) {
          const inc = await makeIncident({}, { status });
          const res = await agentFor(warden)
            .post(`/api/staff/incidents/${inc.id}/assign`)
            .send({ version: inc.version, workerName: 'Ravi', dueAt });

          expect(res.status).toBe(409);
          expect(res.body.error.code).toBe('BAD_STATE');

          const countRes = await pool.query<{ cnt: string }>(
            'select count(*)::text as cnt from assignments where incident_id = $1',
            [inc.id],
          );
          expect(countRes.rows[0]?.cnt).toBe('0');
          expect(await eventRows(inc.id)).toEqual([]);
        }
        expect(transitioned).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'rejects invalid assign fields and strips extra privileged fields across acknowledge, assign, and status',
      async () => {
        const warden = await makeUser('warden', { name: 'Honest Warden' });
        const admin = await makeUser('admin', { name: 'Other Admin' });
        const incident = await makeIncident({ reopen_count: 1, flagged: true }, { status: 'open' });
        const dueAt = futureIso(24);

        for (const badBody of [
          { version: incident.version, workerName: '   ', dueAt },
          { version: incident.version, workerName: 'Bad\u0000Name', dueAt },
          { version: incident.version, workerName: 'Ravi', dueAt: '2030-01-01T12:00:00' },
        ]) {
          const res = await agentFor(warden)
            .post(`/api/staff/incidents/${incident.id}/assign`)
            .send(badBody);
          expect(res.status).toBe(422);
          expect(res.body.error.code).toBe('VALIDATION');
        }

        const ackRes = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/acknowledge`)
          .send({
            version: incident.version,
            status: 'verified_closed',
            ownerId: admin.id,
            actorRole: 'admin',
            actorLabel: 'Spoofed',
          });
        expect(ackRes.status).toBe(200);
        expect(ackRes.body.status).toBe('acknowledged');

        const forgedToken = 'forged-client-token-should-be-ignored';
        const assignRes = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/assign`)
          .send({
            version: ackRes.body.version,
            workerName: 'Ravi Plumber',
            dueAt,
            ownerId: admin.id,
            status: 'verified_closed',
            token: forgedToken,
            workerUrl: 'https://evil.example/w#forged',
            role: 'admin',
          });
        expect(assignRes.status).toBe(200);
        expect(assignRes.body.incident.status).toBe('assigned');
        const issuedToken = extractToken(String(assignRes.body.workerUrl ?? ''));
        expect(issuedToken === forgedToken).toBe(false);
        expect(issuedToken.length).toBeGreaterThanOrEqual(43);

        const afterAssign = await readIncident(incident.id);
        expect(afterAssign?.owner_id).toBe(warden.id);

        const statusRes = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/status`)
          .send({
            version: assignRes.body.incident.version,
            action: 'start',
            actorRole: 'admin',
            ownerId: admin.id,
            reopenCount: 0,
            flagged: false,
            status: 'verified_closed',
          });
        expect(statusRes.status).toBe(200);
        expect(statusRes.body.status).toBe('in_progress');

        const afterStatus = await readIncident(incident.id);
        expect(afterStatus).toMatchObject({
          status: 'in_progress',
          owner_id: warden.id,
          reopen_count: 1,
          flagged: true,
        });

        const evs = await eventRows(incident.id);
        for (const ev of evs) {
          expect(ev.actor_id).toBe(warden.id);
          expect(ev.actor_role).toBe('warden');
          expect(ev.actor_label).toBe('Honest Warden');
        }
      },
      TIMEOUT,
    );

    it(
      'rejects disallowed actions on POST /api/staff/incidents/:id/status for wardens',
      async () => {
        const warden = await makeUser('warden');
        const incident = await makeIncident({}, { status: 'assigned' });
        const before = await readIncident(incident.id);

        for (const action of [
          'confirm',
          'reopen',
          'admin_close',
          'assign',
          'acknowledge',
          'timeout',
        ]) {
          const res = await agentFor(warden)
            .post(`/api/staff/incidents/${incident.id}/status`)
            .send({ version: incident.version, action, reason: 'Disallowed' });
          expect(res.status).toBe(422);
          expect(res.body.error.code).toBe('VALIDATION');
        }

        expect(await readIncident(incident.id)).toEqual(before);
        expect(await eventRows(incident.id)).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'allows warden to revoke an active link and returns 404 on malformed id',
      async () => {
        const warden = await makeUser('warden');
        const incident = await makeIncident({}, { status: 'assigned' });
        const assignment = await makeAssignment(incident.id, { createdBy: warden.id });

        const badId = await agentFor(warden).post('/api/staff/incidents/not-a-uuid/revoke-link');
        expect(badId.status).toBe(404);
        expect(badId.body.error.code).toBe('NOT_FOUND');

        const ok = await agentFor(warden).post(
          `/api/staff/incidents/${incident.id}/revoke-link`,
        );
        expect(ok.status).toBe(200);
        expect(ok.body).toEqual({ ok: true, revokedCount: 1 });
        expect((await readAssignment(assignment.id))?.revoked_at).not.toBeNull();
      },
      TIMEOUT,
    );
  });
});
