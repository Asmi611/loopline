import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { events } from '../../src/core/events.js';
import { asUser, makeAssignment, makeIncident, makeLocation, makeUser, resetDb } from '../factories.js';
import type { TestUser } from '../factories.js';

const TIMEOUT = 30_000;

const transitioned: string[] = [];
events.on('incident.transitioned', (payload) => {
  transitioned.push(payload.incidentId);
});

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

async function setCreatedAt(incidentId: string, intervalSql: string): Promise<void> {
  await pool.query(
    `update incidents set created_at = now() - ${intervalSql} where id = $1`,
    [incidentId],
  );
}

async function readIncident(incidentId: string) {
  const { rows } = await pool.query<{
    status: string;
    version: number;
    review_at: Date | null;
  }>('select status, version, review_at from incidents where id = $1', [incidentId]);
  return rows[0];
}

async function eventRows(incidentId: string) {
  const { rows } = await pool.query<{
    action: string;
    old_state: string | null;
    new_state: string | null;
    actor_role: string;
    actor_label: string;
    reason: string | null;
  }>(
    `select action, old_state, new_state, actor_role, actor_label, reason
     from incident_events where incident_id = $1 order by id asc`,
    [incidentId],
  );
  return rows;
}

describe('staff queue and triage API', () => {
  beforeEach(async () => {
    await resetDb();
    transitioned.length = 0;
  }, 60_000);

  describe('role limits', () => {
    it(
      'returns 401 without a session on all staff routes',
      async () => {
        const incident = await makeIncident({}, { status: 'open' });

        expect((await request(app).get('/api/staff/queue')).status).toBe(401);
        expect(
          (await request(app).post(`/api/staff/incidents/${incident.id}/acknowledge`).send({ version: incident.version }))
            .status,
        ).toBe(401);
        expect(
          (
            await request(app)
              .post(`/api/staff/incidents/${incident.id}/status`)
              .send({ version: incident.version, action: 'start' })
          ).status,
        ).toBe(401);
      },
      TIMEOUT,
    );

    it(
      'returns 403 for residents on all staff routes',
      async () => {
        const resident = await makeUser('resident');
        const incident = await makeIncident({ created_by: resident.id }, { status: 'assigned' });

        expect((await agentFor(resident).get('/api/staff/queue')).status).toBe(403);
        expect(
          (
            await agentFor(resident)
              .post(`/api/staff/incidents/${incident.id}/acknowledge`)
              .send({ version: incident.version })
          ).status,
        ).toBe(403);
        expect(
          (
            await agentFor(resident)
              .post(`/api/staff/incidents/${incident.id}/status`)
              .send({ version: incident.version, action: 'start' })
          ).status,
        ).toBe(403);

        expect(await eventRows(incident.id)).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'allows admin on queue and acknowledge, but returns 403 on start/need_part/done',
      async () => {
        const admin = await makeUser('admin', { name: 'Admin One' });
        const openIncident = await makeIncident({}, { status: 'open' });
        const assignedIncident = await makeIncident({}, { status: 'assigned' });

        const queueRes = await agentFor(admin).get('/api/staff/queue');
        expect(queueRes.status).toBe(200);
        expect(queueRes.body).toHaveLength(2);

        const ackRes = await agentFor(admin)
          .post(`/api/staff/incidents/${openIncident.id}/acknowledge`)
          .send({ version: openIncident.version });
        expect(ackRes.status).toBe(200);
        expect(ackRes.body.status).toBe('acknowledged');

        const reviewAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        for (const payload of [
          { version: assignedIncident.version, action: 'start' },
          { version: assignedIncident.version, action: 'need_part', reason: 'Need valve', reviewAt },
          { version: assignedIncident.version, action: 'done' },
        ]) {
          const res = await agentFor(admin)
            .post(`/api/staff/incidents/${assignedIncident.id}/status`)
            .send(payload);
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe('FORBIDDEN');
        }

        expect(await readIncident(assignedIncident.id)).toMatchObject({
          status: 'assigned',
          version: assignedIncident.version,
        });
        expect(await eventRows(assignedIncident.id)).toEqual([]);
        expect(transitioned).toEqual([openIncident.id]);
      },
      TIMEOUT,
    );
  });

  describe('GET /api/staff/queue', () => {
    it(
      'excludes closed statuses by default and supports status and category filters',
      async () => {
        const warden = await makeUser('warden');
        const openPlumbing = await makeIncident({ category: 'plumbing' }, { status: 'open' });
        const awaitingFood = await makeIncident({ category: 'food' }, { status: 'awaiting_confirmation' });
        const verifiedClosed = await makeIncident({ category: 'plumbing' }, { status: 'verified_closed' });
        await makeIncident({ category: 'electrical' }, { status: 'closed_unverified' });

        const allRes = await agentFor(warden).get('/api/staff/queue');
        expect(allRes.status).toBe(200);
        const ids = allRes.body.map((item: { id: string }) => item.id);
        expect(ids).toContain(openPlumbing.id);
        expect(ids).toContain(awaitingFood.id);
        expect(ids).toHaveLength(2);

        const byCategory = await agentFor(warden).get('/api/staff/queue?category=food');
        expect(byCategory.status).toBe(200);
        expect(byCategory.body.map((item: { id: string }) => item.id)).toEqual([awaitingFood.id]);

        const byClosedStatus = await agentFor(warden).get('/api/staff/queue?status=verified_closed');
        expect(byClosedStatus.status).toBe(200);
        expect(byClosedStatus.body.map((item: { id: string }) => item.id)).toEqual([verifiedClosed.id]);

        const badStatus = await agentFor(warden).get('/api/staff/queue?status=not_a_status');
        expect(badStatus.status).toBe(422);
        expect(badStatus.body.error.code).toBe('VALIDATION');

        const badCategory = await agentFor(warden).get('/api/staff/queue?category=magic');
        expect(badCategory.status).toBe(422);
        expect(badCategory.body.error.code).toBe('VALIDATION');
      },
      TIMEOUT,
    );

    it(
      'orders severe first, then overdue, then oldest',
      async () => {
        const warden = await makeUser('warden');
        const pastDue = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
        const futureDue = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

        const severeNew = await makeIncident({ severity: 'severe', due_at: futureDue }, { status: 'open' });
        const overdueNew = await makeIncident({ severity: 'medium', due_at: pastDue }, { status: 'assigned' });
        const oldestRegular = await makeIncident({ severity: 'low', due_at: futureDue }, { status: 'open' });
        const awaitingPastDue = await makeIncident(
          { severity: 'high', due_at: pastDue },
          { status: 'awaiting_confirmation' },
        );
        const newestRegular = await makeIncident({ severity: 'medium', due_at: null }, { status: 'open' });

        await setCreatedAt(severeNew.id, "interval '10 minutes'");
        await setCreatedAt(overdueNew.id, "interval '30 minutes'");
        await setCreatedAt(oldestRegular.id, "interval '5 hours'");
        await setCreatedAt(awaitingPastDue.id, "interval '3 hours'");
        await setCreatedAt(newestRegular.id, "interval '1 hour'");

        const res = await agentFor(warden).get('/api/staff/queue');
        expect(res.status).toBe(200);

        const ordered = res.body as Array<{
          id: string;
          overdue: boolean;
          ageHours: number;
        }>;
        expect(ordered.map((row) => row.id)).toEqual([
          severeNew.id,
          overdueNew.id,
          oldestRegular.id,
          awaitingPastDue.id,
          newestRegular.id,
        ]);

        const byId = new Map(ordered.map((row) => [row.id, row]));
        expect(byId.get(overdueNew.id)?.overdue).toBe(true);
        expect(byId.get(awaitingPastDue.id)?.overdue).toBe(false);
        expect(byId.get(oldestRegular.id)?.overdue).toBe(false);
        expect(byId.get(oldestRegular.id)?.ageHours).toBeGreaterThanOrEqual(4.9);
      },
      TIMEOUT,
    );

    it(
      'computes relatedCount excluding self for same block and category within 30 days, and returns full DTO fields',
      async () => {
        const warden = await makeUser('warden', { name: 'Warden One' });
        const reporter = await makeUser('resident', { name: 'Reporter R' });
        const locA1 = await makeLocation({ block: 'Block A', floor: '1', room: '101' });
        const locA2 = await makeLocation({ block: 'Block A', floor: '2', room: '202' });
        const locB1 = await makeLocation({ block: 'Block B', floor: '1', room: '101' });

        const target = await makeIncident(
          { created_by: reporter.id, category: 'plumbing', location_id: locA1.id, owner_id: warden.id },
          { status: 'assigned' },
        );
        await makeAssignment(target.id, { workerName: 'Ravi Plumber', createdBy: warden.id });

        // Same block + same category, within 30 days (counts toward target).
        const peerRecent = await makeIncident({ category: 'plumbing', location_id: locA2.id }, { status: 'open' });
        const peerClosedRecent = await makeIncident(
          { category: 'plumbing', location_id: locA1.id },
          { status: 'verified_closed' },
        );
        await setCreatedAt(peerClosedRecent.id, "interval '20 days'");

        // Should NOT count toward target: older than 30 days, different category, different block, null location.
        const peerOld = await makeIncident({ category: 'plumbing', location_id: locA2.id }, { status: 'open' });
        await setCreatedAt(peerOld.id, "interval '31 days'");
        const diffCategory = await makeIncident({ category: 'electrical', location_id: locA1.id }, { status: 'open' });
        const diffBlock = await makeIncident({ category: 'plumbing', location_id: locB1.id }, { status: 'open' });
        const noLocation = await makeIncident({ category: 'food', location_id: null }, { status: 'open' });

        const res = await agentFor(warden).get('/api/staff/queue');
        expect(res.status).toBe(200);

        const byId = new Map(
          (res.body as Array<Record<string, unknown>>).map((row) => [String(row.id), row]),
        );

        expect(byId.get(target.id)).toMatchObject({
          id: target.id,
          category: 'plumbing',
          locationText: 'Block A, Floor 1, 101',
          ownerName: 'Warden One',
          workerName: 'Ravi Plumber',
          reporterName: 'Reporter R',
          relatedCount: 2,
        });
        expect(byId.get(peerRecent.id)?.relatedCount).toBe(2);
        // peerOld is >30 days old itself, so all 3 recent Block A plumbing rows count.
        expect(byId.get(peerOld.id)?.relatedCount).toBe(3);
        expect(byId.get(diffCategory.id)?.relatedCount).toBe(0);
        expect(byId.get(diffBlock.id)?.relatedCount).toBe(0);
        expect(byId.get(noLocation.id)?.relatedCount).toBe(0);
      },
      TIMEOUT,
    );
  });

  describe('POST /api/staff/incidents/:id/acknowledge', () => {
    it(
      'acknowledges an open incident, records an event and emits once',
      async () => {
        const warden = await makeUser('warden', { name: 'Warden Alpha' });
        const incident = await makeIncident({}, { status: 'open' });

        const res = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/acknowledge`)
          .send({ version: incident.version });

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('acknowledged');
        expect(res.body.version).toBe(incident.version + 1);

        expect(await eventRows(incident.id)).toEqual([
          {
            action: 'acknowledge',
            old_state: 'open',
            new_state: 'acknowledged',
            actor_role: 'warden',
            actor_label: 'Warden Alpha',
            reason: null,
          },
        ]);
        expect(transitioned).toEqual([incident.id]);
      },
      TIMEOUT,
    );

    it(
      'returns 409 for a stale version and changes nothing',
      async () => {
        const warden = await makeUser('warden');
        const incident = await makeIncident({}, { status: 'open' });

        const res = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/acknowledge`)
          .send({ version: incident.version + 2 });

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('VERSION_CONFLICT');
        expect(await readIncident(incident.id)).toMatchObject({ status: 'open', version: incident.version });
        expect(await eventRows(incident.id)).toEqual([]);
        expect(transitioned).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'returns 404 for unknown or malformed ids and 409 for invalid state',
      async () => {
        const warden = await makeUser('warden');
        const assigned = await makeIncident({}, { status: 'assigned' });

        expect(
          (await agentFor(warden).post('/api/staff/incidents/not-a-uuid/acknowledge').send({ version: 1 })).status,
        ).toBe(404);
        expect(
          (await agentFor(warden).post(`/api/staff/incidents/${randomUUID()}/acknowledge`).send({ version: 1 })).status,
        ).toBe(404);

        const badState = await agentFor(warden)
          .post(`/api/staff/incidents/${assigned.id}/acknowledge`)
          .send({ version: assigned.version });
        expect(badState.status).toBe(409);
        expect(badState.body.error.code).toBe('BAD_STATE');
      },
      TIMEOUT,
    );

    it(
      'handles two wardens acknowledging at once: one 200, one 409, one event',
      async () => {
        const wardenA = await makeUser('warden', { name: 'Warden A' });
        const wardenB = await makeUser('warden', { name: 'Warden B' });
        const incident = await makeIncident({}, { status: 'open' });

        const [resA, resB] = await Promise.all([
          agentFor(wardenA)
            .post(`/api/staff/incidents/${incident.id}/acknowledge`)
            .send({ version: incident.version }),
          agentFor(wardenB)
            .post(`/api/staff/incidents/${incident.id}/acknowledge`)
            .send({ version: incident.version }),
        ]);

        expect([resA.status, resB.status].sort()).toEqual([200, 409]);
        const conflict = resA.status === 409 ? resA : resB;
        expect(conflict.body.error.code).toBe('VERSION_CONFLICT');
        expect(await readIncident(incident.id)).toMatchObject({
          status: 'acknowledged',
          version: incident.version + 1,
        });
        expect(await eventRows(incident.id)).toHaveLength(1);
        expect(transitioned).toHaveLength(1);
      },
      TIMEOUT,
    );
  });

  describe('POST /api/staff/incidents/:id/status', () => {
    it(
      'runs start, need_part and done transitions and notifies reporter on done',
      async () => {
        const reporter = await makeUser('resident');
        const warden = await makeUser('warden', { name: 'Warden Beta' });
        const incident = await makeIncident({ created_by: reporter.id }, { status: 'assigned' });
        const reviewAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();

        const startRes = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/status`)
          .send({ version: incident.version, action: 'start' });
        expect(startRes.status).toBe(200);
        expect(startRes.body.status).toBe('in_progress');

        const waitRes = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/status`)
          .send({
            version: startRes.body.version,
            action: 'need_part',
            reason: 'Waiting for replacement valve',
            reviewAt,
          });
        expect(waitRes.status).toBe(200);
        expect(waitRes.body.status).toBe('waiting');
        expect(waitRes.body.reviewAt).toBe(reviewAt);

        const doneRes = await agentFor(warden)
          .post(`/api/staff/incidents/${incident.id}/status`)
          .send({ version: waitRes.body.version, action: 'done' });
        expect(doneRes.status).toBe(200);
        expect(doneRes.body.status).toBe('awaiting_confirmation');

        const eventsList = await eventRows(incident.id);
        expect(eventsList.map((e) => e.action)).toEqual(['start', 'need_part', 'done']);
        expect(eventsList[1]?.reason).toBe('Waiting for replacement valve');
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
      'returns 422 when need_part is missing reason or reviewAt',
      async () => {
        const warden = await makeUser('warden');
        const incident = await makeIncident({}, { status: 'assigned' });
        const reviewAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

        for (const body of [
          { version: incident.version, action: 'need_part', reviewAt },
          { version: incident.version, action: 'need_part', reason: '   ', reviewAt },
          { version: incident.version, action: 'need_part', reason: 'has\u0000nul', reviewAt },
          { version: incident.version, action: 'need_part', reason: 'Part ordered' },
          { version: incident.version, action: 'need_part', reason: 'Part ordered', reviewAt: 'not-a-date' },
        ]) {
          const res = await agentFor(warden)
            .post(`/api/staff/incidents/${incident.id}/status`)
            .send(body);
          expect(res.status).toBe(422);
          expect(res.body.error.code).toBe('VALIDATION');
        }

        expect(await readIncident(incident.id)).toMatchObject({
          status: 'assigned',
          version: incident.version,
          review_at: null,
        });
        expect(await eventRows(incident.id)).toEqual([]);
        expect(transitioned).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'returns 409 for stale version and handles two wardens updating status at once',
      async () => {
        const wardenA = await makeUser('warden', { name: 'Warden A' });
        const wardenB = await makeUser('warden', { name: 'Warden B' });
        const incident = await makeIncident({}, { status: 'assigned' });

        const stale = await agentFor(wardenA)
          .post(`/api/staff/incidents/${incident.id}/status`)
          .send({ version: incident.version + 3, action: 'start' });
        expect(stale.status).toBe(409);
        expect(stale.body.error.code).toBe('VERSION_CONFLICT');

        const [resA, resB] = await Promise.all([
          agentFor(wardenA)
            .post(`/api/staff/incidents/${incident.id}/status`)
            .send({ version: incident.version, action: 'start' }),
          agentFor(wardenB)
            .post(`/api/staff/incidents/${incident.id}/status`)
            .send({ version: incident.version, action: 'done' }),
        ]);

        expect([resA.status, resB.status].sort()).toEqual([200, 409]);
        expect(await readIncident(incident.id)).toMatchObject({ version: incident.version + 1 });
        expect(await eventRows(incident.id)).toHaveLength(1);
        expect(transitioned).toHaveLength(1);
      },
      TIMEOUT,
    );
  });
});
