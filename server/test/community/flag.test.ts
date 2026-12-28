import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { asUser, makeIncident, makeUser, resetDb } from '../factories.js';
import type { TestUser } from '../factories.js';

const TIMEOUT = 30_000;

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

function flagRequest(user: TestUser, incidentId: string, body: unknown) {
  return agentFor(user).post(`/api/community/incidents/${incidentId}/flag`).send(body as object);
}

async function flagEvents(incidentId: string) {
  const { rows } = await pool.query<{
    actor_id: string | null;
    actor_role: string;
    actor_label: string;
    action: string;
    old_state: string | null;
    new_state: string | null;
    reason: string | null;
  }>(
    `select actor_id, actor_role, actor_label, action, old_state, new_state, reason
     from incident_events
     where incident_id = $1 and action = 'flag'
     order by id asc`,
    [incidentId],
  );
  return rows;
}

async function incidentRow(incidentId: string) {
  const { rows } = await pool.query<{ flagged: boolean; status: string; version: number }>(
    'select flagged, status, version from incidents where id = $1',
    [incidentId],
  );
  return rows[0];
}

describe('POST /api/community/incidents/:id/flag', () => {
  beforeEach(async () => {
    await resetDb();
  }, 60_000);

  it(
    'lets a warden flag once: one event, flagged true, status and version unchanged',
    async () => {
      const reporter = await makeUser('resident');
      const warden = await makeUser('warden');
      const incident = await makeIncident({ created_by: reporter.id }, { status: 'assigned' });

      const res = await flagRequest(warden, incident.id, { reason: '  Looks like a duplicate  ' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ flagged: true });

      const row = await incidentRow(incident.id);
      expect(row?.flagged).toBe(true);
      expect(row?.status).toBe('assigned');
      expect(row?.version).toBe(incident.version);

      const events = await flagEvents(incident.id);
      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({
        actor_id: warden.id,
        actor_role: 'warden',
        actor_label: warden.name,
        action: 'flag',
        old_state: 'assigned',
        new_state: 'assigned',
        reason: 'Looks like a duplicate',
      });
    },
    TIMEOUT,
  );

  it(
    'a second flag writes no second event and keeps the first reason',
    async () => {
      const reporter = await makeUser('resident');
      const warden = await makeUser('warden');
      const incident = await makeIncident({ created_by: reporter.id });

      const first = await flagRequest(warden, incident.id, { reason: 'First reason' });
      const second = await flagRequest(warden, incident.id, { reason: 'Second reason' });

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.body).toEqual({ flagged: true });

      const events = await flagEvents(incident.id);
      expect(events).toHaveLength(1);
      expect(events[0]?.reason).toBe('First reason');
      expect((await incidentRow(incident.id))?.status).toBe(incident.status);
    },
    TIMEOUT,
  );

  it(
    'rejects residents and admins with 403, and no session with 401',
    async () => {
      const reporter = await makeUser('resident');
      const other = await makeUser('resident');
      const admin = await makeUser('admin');
      const incident = await makeIncident({ created_by: reporter.id });

      for (const user of [reporter, other, admin]) {
        const res = await flagRequest(user, incident.id, { reason: 'Not allowed' });
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }

      const noSession = await request(app)
        .post(`/api/community/incidents/${incident.id}/flag`)
        .send({ reason: 'No session' });
      expect(noSession.status).toBe(401);

      expect((await incidentRow(incident.id))?.flagged).toBe(false);
      expect(await flagEvents(incident.id)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'requires a reason: missing, empty, too long or wrong type gets 422',
    async () => {
      const reporter = await makeUser('resident');
      const warden = await makeUser('warden');
      const incident = await makeIncident({ created_by: reporter.id });

      const badBodies: unknown[] = [
        {},
        { reason: '' },
        { reason: '   ' },
        { reason: 'x'.repeat(1001) },
        { reason: 42 },
        { reason: null },
      ];
      for (const body of badBodies) {
        const res = await flagRequest(warden, incident.id, body);
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION');
      }

      expect((await incidentRow(incident.id))?.flagged).toBe(false);
      expect(await flagEvents(incident.id)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'flags a closed incident without changing its status, and gives 404 for unknown ids',
    async () => {
      const reporter = await makeUser('resident');
      const warden = await makeUser('warden');
      const closed = await makeIncident(
        { created_by: reporter.id },
        { status: 'verified_closed' },
      );

      const res = await flagRequest(warden, closed.id, { reason: 'Suspicious after closure' });
      expect(res.status).toBe(200);
      expect((await incidentRow(closed.id))?.status).toBe('verified_closed');
      const events = await flagEvents(closed.id);
      expect(events).toHaveLength(1);
      expect(events[0]?.old_state).toBe('verified_closed');
      expect(events[0]?.new_state).toBe('verified_closed');

      const unknown = await flagRequest(warden, '00000000-0000-4000-8000-000000000000', {
        reason: 'No such incident',
      });
      expect(unknown.status).toBe(404);
      const malformed = await flagRequest(warden, 'not-a-uuid', { reason: 'No such incident' });
      expect(malformed.status).toBe(404);
    },
    TIMEOUT,
  );
});
