import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { events } from '../../src/core/events.js';
import { asUser, makeAssignment, makeIncident, makeLocation, makeUser, resetDb } from '../factories.js';
import type { TestUser } from '../factories.js';

const SLOW_TIMEOUT = 90_000;

// Count 'incident.transitioned' emissions for the whole file, then clear between tests.
const transitioned: string[] = [];
events.on('incident.transitioned', (payload) => {
  transitioned.push(payload.incidentId);
});

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

async function addSupporter(incidentId: string, userId: string): Promise<void> {
  await pool.query(
    'insert into incident_supporters (incident_id, user_id) values ($1, $2)',
    [incidentId, userId],
  );
}

async function addCreatedEvent(incidentId: string, actorId: string): Promise<void> {
  await pool.query(
    `insert into incident_events
       (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state)
     values ($1, $2, 'resident', 'Resident', 'created', null, 'open')`,
    [incidentId, actorId],
  );
}

async function eventCount(incidentId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    'select count(*)::int as n from incident_events where incident_id = $1',
    [incidentId],
  );
  return rows[0]?.n ?? -1;
}

describe('incident detail routes', () => {
  beforeEach(async () => {
    await resetDb();
    transitioned.length = 0;
  }, 60_000);

  describe('GET /api/incidents/:id', () => {
    it(
      'gives the reporter full detail',
      async () => {
        const reporter = await makeUser('resident', { name: 'Aarav Reporter' });
        const location = await makeLocation({ block: 'Block A', floor: '2', room: '214' });
        const incident = await makeIncident(
          {
            created_by: reporter.id,
            description: 'The tap leaks badly',
            location_id: location.id,
            flagged: true,
          },
          { status: 'assigned' },
        );

        const res = await agentFor(reporter).get(`/api/incidents/${incident.id}`);

        expect(res.status).toBe(200);
        expect(res.body.id).toBe(incident.id);
        expect(res.body.description).toBe('The tap leaks badly');
        expect(res.body.locationId).toBe(location.id);
        expect(res.body.reporterName).toBe('Aarav Reporter');
        expect(res.body.isReporter).toBe(true);
        expect(res.body.flagged).toBe(true);
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives a supporter full detail but no reporter name',
      async () => {
        const reporter = await makeUser('resident', { name: 'Aarav Reporter' });
        const supporter = await makeUser('resident', { name: 'Bela Supporter' });
        const incident = await makeIncident({
          created_by: reporter.id,
          description: 'The tap leaks badly',
        });
        await addSupporter(incident.id, supporter.id);

        const res = await agentFor(supporter).get(`/api/incidents/${incident.id}`);

        expect(res.status).toBe(200);
        expect(res.body.description).toBe('The tap leaks badly');
        expect(res.body.isSupporter).toBe(true);
        expect(res.body.reporterName).toBeNull();
        expect(JSON.stringify(res.body)).not.toContain('Aarav');
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives an unrelated resident the redacted summary',
      async () => {
        const reporter = await makeUser('resident', { name: 'Aarav Reporter' });
        const warden = await makeUser('warden', { name: 'Warden One' });
        const stranger = await makeUser('resident', { name: 'Chet Stranger' });
        const location = await makeLocation({ block: 'Block A', floor: '2', room: 'ROOM-ZZ214' });
        const incident = await makeIncident(
          {
            created_by: reporter.id,
            description: 'The tap leaks badly',
            location_id: location.id,
            owner_id: warden.id,
            flagged: true,
          },
          { status: 'assigned' },
        );
        await makeAssignment(incident.id, { workerName: 'Worker Zee' });

        const res = await agentFor(stranger).get(`/api/incidents/${incident.id}`);

        expect(res.status).toBe(200);
        expect(res.body.id).toBe(incident.id);
        // Summary fields stay: category, block, floor, status, supporter count.
        expect(res.body.category).toBe('plumbing');
        expect(res.body.status).toBe('assigned');
        expect(res.body.locationText).toBe('Block A, Floor 2');

        expect(res.body.description).toBe('');
        expect(res.body.locationId).toBeNull();
        expect(res.body.ownerName).toBeNull();
        expect(res.body.workerName).toBeNull();
        expect(res.body.reporterName).toBeNull();
        expect(res.body.flagged).toBe(false);

        const body = JSON.stringify(res.body);
        expect(body).not.toContain('Aarav');
        expect(body).not.toContain('ROOM-ZZ214');
        expect(body).not.toContain(location.id);
        expect(body).not.toContain('The tap leaks badly');
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives a warden and an admin full detail',
      async () => {
        const reporter = await makeUser('resident', { name: 'Aarav Reporter' });
        const warden = await makeUser('warden');
        const admin = await makeUser('admin');
        const incident = await makeIncident({
          created_by: reporter.id,
          description: 'The tap leaks badly',
        });

        const asWarden = await agentFor(warden).get(`/api/incidents/${incident.id}`);
        const asAdmin = await agentFor(admin).get(`/api/incidents/${incident.id}`);

        expect(asWarden.status).toBe(200);
        expect(asWarden.body.description).toBe('The tap leaks badly');
        expect(asWarden.body.reporterName).toBe('Aarav Reporter');
        expect(asAdmin.status).toBe(200);
        expect(asAdmin.body.reporterName).toBe('Aarav Reporter');
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives 401 without a session and 404 for unknown or malformed ids',
      async () => {
        const reporter = await makeUser('resident');
        const incident = await makeIncident({ created_by: reporter.id });

        const anonymous = await request(app).get(`/api/incidents/${incident.id}`);
        expect(anonymous.status).toBe(401);

        const unknown = await agentFor(reporter).get(`/api/incidents/${randomUUID()}`);
        expect(unknown.status).toBe(404);
        expect(unknown.body.error.code).toBe('NOT_FOUND');

        const malformed = await agentFor(reporter).get('/api/incidents/not-a-uuid');
        expect(malformed.status).toBe(404);
        expect(malformed.body.error.code).toBe('NOT_FOUND');
      },
      SLOW_TIMEOUT,
    );
  });

  describe('GET /api/incidents/:id/events', () => {
    it(
      'returns events to the reporter with the "Resident" label and no reporter name',
      async () => {
        const reporter = await makeUser('resident', { name: 'Aarav Reporter' });
        const incident = await makeIncident({ created_by: reporter.id });
        await addCreatedEvent(incident.id, reporter.id);

        const res = await agentFor(reporter).get(`/api/incidents/${incident.id}/events`);

        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(res.body).toHaveLength(1);
        expect(res.body[0].action).toBe('created');
        expect(res.body[0].actorLabel).toBe('Resident');
        expect(JSON.stringify(res.body)).not.toContain('Aarav');
        expect(JSON.stringify(res.body)).not.toContain('Reporter');
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives 200 to a warden, 404 to an unrelated resident and 401 without a session',
      async () => {
        const reporter = await makeUser('resident');
        const warden = await makeUser('warden');
        const stranger = await makeUser('resident');
        const incident = await makeIncident({ created_by: reporter.id });

        const asWarden = await agentFor(warden).get(`/api/incidents/${incident.id}/events`);
        expect(asWarden.status).toBe(200);

        const asStranger = await agentFor(stranger).get(`/api/incidents/${incident.id}/events`);
        expect(asStranger.status).toBe(404);
        expect(asStranger.body.error.code).toBe('NOT_FOUND');

        const anonymous = await request(app).get(`/api/incidents/${incident.id}/events`);
        expect(anonymous.status).toBe(401);

        const malformed = await agentFor(warden).get('/api/incidents/not-a-uuid/events');
        expect(malformed.status).toBe(404);
      },
      SLOW_TIMEOUT,
    );
  });

  describe('GET /api/incidents?mine=1', () => {
    it(
      'returns my reported and supported incidents, newest first, and excludes others',
      async () => {
        const me = await makeUser('resident');
        const other = await makeUser('resident');

        const oldest = await makeIncident({ created_by: me.id });
        const notMine = await makeIncident({ created_by: other.id });
        const supported = await makeIncident({ created_by: other.id });
        await addSupporter(supported.id, me.id);

        // Fixed times make the order deterministic.
        await pool.query(
          `update incidents set created_at = case id when $1 then now() - interval '1 hour'
                                                 when $2 then now() - interval '2 hours'
                                                 else now() - interval '30 minutes' end
           where id = any($3::uuid[])`,
          [supported.id, oldest.id, [oldest.id, notMine.id, supported.id]],
        );

        const res = await agentFor(me).get('/api/incidents?mine=1');

        expect(res.status).toBe(200);
        expect(res.body.map((i: { id: string }) => i.id)).toEqual([supported.id, oldest.id]);
        expect(res.body.map((i: { id: string }) => i.id)).not.toContain(notMine.id);
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives 403 to a warden, 401 without a session and 422 without mine=1',
      async () => {
        const warden = await makeUser('warden');
        const resident = await makeUser('resident');

        const asWarden = await agentFor(warden).get('/api/incidents?mine=1');
        expect(asWarden.status).toBe(403);

        const anonymous = await request(app).get('/api/incidents?mine=1');
        expect(anonymous.status).toBe(401);

        const noMine = await agentFor(resident).get('/api/incidents');
        expect(noMine.status).toBe(422);
        expect(noMine.body.error.code).toBe('VALIDATION');
      },
      SLOW_TIMEOUT,
    );
  });

  describe('POST /api/incidents/:id/admin-close', () => {
    it(
      'closes an open incident, adds one event and emits once',
      async () => {
        const admin = await makeUser('admin', { name: 'Admin One' });
        const reporter = await makeUser('resident');
        const incident = await makeIncident({ created_by: reporter.id });

        const res = await agentFor(admin)
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send({ reason: 'Duplicate of another report', version: incident.version });

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('closed_unverified');
        expect(res.body.version).toBe(incident.version + 1);

        const { rows } = await pool.query<{
          action: string;
          old_state: string;
          new_state: string;
          reason: string;
          actor_role: string;
        }>(
          `select action, old_state, new_state, reason, actor_role
           from incident_events where incident_id = $1 order by id desc limit 1`,
          [incident.id],
        );
        expect(rows[0]).toMatchObject({
          action: 'admin_close',
          old_state: 'open',
          new_state: 'closed_unverified',
          reason: 'Duplicate of another report',
          actor_role: 'admin',
        });
        expect(await eventCount(incident.id)).toBe(1);
        expect(transitioned.filter((id) => id === incident.id)).toHaveLength(1);
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives 409 for a stale version and changes nothing',
      async () => {
        const admin = await makeUser('admin');
        const reporter = await makeUser('resident');
        const incident = await makeIncident({ created_by: reporter.id });

        const res = await agentFor(admin)
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send({ reason: 'Stale tab', version: incident.version + 5 });

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('VERSION_CONFLICT');
        expect(await eventCount(incident.id)).toBe(0);
        expect(transitioned).toHaveLength(0);

        const { rows } = await pool.query<{ status: string; version: number }>(
          'select status, version from incidents where id = $1',
          [incident.id],
        );
        expect(rows[0]).toMatchObject({ status: 'open', version: incident.version });
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives 409 and no event when the incident is already closed',
      async () => {
        const admin = await makeUser('admin');
        const reporter = await makeUser('resident');
        const incident = await makeIncident({ created_by: reporter.id }, { status: 'verified_closed' });

        const res = await agentFor(admin)
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send({ reason: 'Late close', version: incident.version });

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('BAD_STATE');
        expect(await eventCount(incident.id)).toBe(0);
        expect(transitioned).toHaveLength(0);
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives 422 for a missing reason',
      async () => {
        const admin = await makeUser('admin');
        const reporter = await makeUser('resident');
        const incident = await makeIncident({ created_by: reporter.id });

        const res = await agentFor(admin)
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send({ version: incident.version });

        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION');
        expect(await eventCount(incident.id)).toBe(0);
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives 403 to a warden and a resident, 401 without a session, 404 for a bad id',
      async () => {
        const warden = await makeUser('warden');
        const resident = await makeUser('resident');
        const incident = await makeIncident({ created_by: resident.id });
        const body = { reason: 'Bad role', version: incident.version };

        const asWarden = await agentFor(warden)
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send(body);
        expect(asWarden.status).toBe(403);

        const asResident = await agentFor(resident)
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send(body);
        expect(asResident.status).toBe(403);

        const anonymous = await request(app)
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send(body);
        expect(anonymous.status).toBe(401);

        const admin = await makeUser('admin');
        const unknown = await agentFor(admin)
          .post(`/api/incidents/${randomUUID()}/admin-close`)
          .send(body);
        expect(unknown.status).toBe(404);

        const malformed = await agentFor(admin)
          .post('/api/incidents/not-a-uuid/admin-close')
          .send(body);
        expect(malformed.status).toBe(404);

        expect(await eventCount(incident.id)).toBe(0);
      },
      SLOW_TIMEOUT,
    );
  });
});
