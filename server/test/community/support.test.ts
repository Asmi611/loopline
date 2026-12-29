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
  makeMess,
  makeUser,
  resetDb,
} from '../factories.js';
import type { TestUser } from '../factories.js';

const TIMEOUT = 30_000;

const supported: string[] = [];
events.on('incident.supported', (payload) => {
  supported.push(payload.incidentId);
});

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

function supportRequest(user: TestUser, incidentId: string) {
  return agentFor(user).post(`/api/community/incidents/${incidentId}/support`).send({});
}

function similarRequest(user: TestUser, query: Record<string, string>) {
  return agentFor(user).get('/api/community/similar').query(query);
}

async function supporterIds(incidentId: string): Promise<string[]> {
  const { rows } = await pool.query<{ user_id: string }>(
    'select user_id from incident_supporters where incident_id = $1 order by user_id',
    [incidentId],
  );
  return rows.map((row) => row.user_id);
}

describe('POST /api/community/incidents/:id/support', () => {
  beforeEach(async () => {
    await resetDb();
    supported.length = 0;
  }, 60_000);

  it(
    'adds a supporter once, emits once, and gives the supporter full detail',
    async () => {
      const reporter = await makeUser('resident');
      const supporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      const res = await supportRequest(supporter, incident.id);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ supporterCount: 1 });
      expect(await supporterIds(incident.id)).toEqual([supporter.id]);
      expect(supported).toEqual([incident.id]);

      const detail = await agentFor(supporter).get(`/api/incidents/${incident.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.isSupporter).toBe(true);
      expect(detail.body.supporterCount).toBe(1);
      expect(detail.body.description).toBe('Synthetic test incident');
    },
    TIMEOUT,
  );

  it(
    'handles a double tap: one row, one count, one event',
    async () => {
      const reporter = await makeUser('resident');
      const supporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      const first = await supportRequest(supporter, incident.id);
      const second = await supportRequest(supporter, incident.id);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(first.body.supporterCount).toBe(1);
      expect(second.body.supporterCount).toBe(1);
      expect(await supporterIds(incident.id)).toEqual([supporter.id]);
      expect(supported).toEqual([incident.id]);
    },
    TIMEOUT,
  );

  it(
    'counts different residents separately',
    async () => {
      const reporter = await makeUser('resident');
      const one = await makeUser('resident');
      const two = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      await supportRequest(one, incident.id);
      const res = await supportRequest(two, incident.id);

      expect(res.status).toBe(200);
      expect(res.body.supporterCount).toBe(2);
      expect((await supporterIds(incident.id)).sort()).toEqual([one.id, two.id].sort());
      expect(supported).toEqual([incident.id, incident.id]);
    },
    TIMEOUT,
  );

  it(
    'handles 10 parallel support calls by one user: one row, one count, one event',
    async () => {
      const reporter = await makeUser('resident');
      const supporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      const results = await Promise.all(
        Array.from({ length: 10 }, () => supportRequest(supporter, incident.id)),
      );

      for (const res of results) {
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ supporterCount: 1 });
      }
      expect(await supporterIds(incident.id)).toEqual([supporter.id]);
      expect(supported).toEqual([incident.id]);
    },
    TIMEOUT,
  );

  it(
    'rejects the reporter with 403 and writes nothing',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      const res = await supportRequest(reporter, incident.id);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(await supporterIds(incident.id)).toEqual([]);
      expect(supported).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'gives wardens and admins the detail with isReporter false and isSupporter false',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      for (const staffRole of ['warden', 'admin'] as const) {
        const staff = await makeUser(staffRole);
        const res = await agentFor(staff).get(`/api/incidents/${incident.id}`);

        expect(res.status).toBe(200);
        expect(res.body.isReporter).toBe(false);
        expect(res.body.isSupporter).toBe(false);
        expect(res.body.supporterCount).toBe(0);
        // Staff get reporterName, so the web can spot staff without /auth/me.
        expect(res.body.reporterName).toBe(reporter.name);
      }

      const other = await makeUser('resident');
      const asOther = await agentFor(other).get(`/api/incidents/${incident.id}`);
      expect(asOther.status).toBe(200);
      expect(asOther.body.isReporter).toBe(false);
      expect(asOther.body.reporterName).toBeNull();
    },
    TIMEOUT,
  );

  it(
    'rejects a closed incident with 409 BAD_STATE',
    async () => {
      for (const status of ['verified_closed', 'closed_unverified'] as const) {
        await resetDb();
        const reporter = await makeUser('resident');
        const supporter = await makeUser('resident');
        const incident = await makeIncident({ created_by: reporter.id }, { status });

        const res = await supportRequest(supporter, incident.id);

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('BAD_STATE');
        expect(await supporterIds(incident.id)).toEqual([]);
        expect(supported).toEqual([]);
      }
    },
    TIMEOUT,
  );

  it(
    'rejects wardens and admins with 403, and no session with 401',
    async () => {
      const reporter = await makeUser('resident');
      const warden = await makeUser('warden');
      const admin = await makeUser('admin');
      const incident = await makeIncident({ created_by: reporter.id });

      expect((await supportRequest(warden, incident.id)).status).toBe(403);
      expect((await supportRequest(admin, incident.id)).status).toBe(403);
      expect((await request(app).post(`/api/community/incidents/${incident.id}/support`)).status).toBe(
        401,
      );
      expect(await supporterIds(incident.id)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'gives 404 for an unknown or malformed incident id',
    async () => {
      const resident = await makeUser('resident');

      expect((await supportRequest(resident, '00000000-0000-4000-8000-000000000000')).status).toBe(
        404,
      );
      expect((await supportRequest(resident, 'not-a-uuid')).status).toBe(404);
    },
    TIMEOUT,
  );
});

describe('GET /api/community/similar', () => {
  beforeEach(async () => {
    await resetDb();
    supported.length = 0;
  }, 60_000);

  it(
    'returns up to 5 recent matches for the same category and location, as summaries',
    async () => {
      const viewer = await makeUser('resident');
      const other = await makeUser('resident', { name: 'Other Resident' });
      const place = await makeLocation({ block: 'Block A', floor: '2', room: '212' });
      const elsewhere = await makeLocation({ block: 'Block B', floor: '1', room: '101' });

      const kept: string[] = [];
      for (let i = 0; i < 6; i += 1) {
        const row = await makeIncident({
          category: 'plumbing',
          description: `Tap leak number ${i}`,
          location_id: place.id,
          created_by: other.id,
        });
        kept.push(row.id);
      }
      await makeIncident({ category: 'plumbing', location_id: elsewhere.id, created_by: other.id });
      await makeIncident({ category: 'electrical', location_id: place.id, created_by: other.id });

      const res = await similarRequest(viewer, { category: 'plumbing', locationId: place.id });

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(5);
      const ids = res.body.map((item: { id: string }) => item.id);
      expect(new Set(ids).size).toBe(5);
      for (const id of ids) expect(kept).toContain(id);
      expect(ids).not.toContain(kept[0]);

      for (const item of res.body) {
        expect(item.category).toBe('plumbing');
        expect(item.description).toBe('');
        expect(item.locationId).toBeNull();
        expect(item.locationText).toBe('Block A, Floor 2');
        expect(item.reporterName).toBeNull();
        expect(item.ownerName).toBeNull();
        expect(item.flagged).toBe(false);
      }
    },
    TIMEOUT,
  );

  it(
    'filters food reports by mess and meal',
    async () => {
      const viewer = await makeUser('resident');
      const north = await makeMess('North Mess');
      const south = await makeMess('South Mess');
      const lunch = await makeIncident({
        category: 'food',
        mess_id: north.id,
        meal: 'lunch',
        description: 'Rice was cold',
      });
      await makeIncident({ category: 'food', mess_id: north.id, meal: 'dinner' });
      await makeIncident({ category: 'food', mess_id: south.id, meal: 'lunch' });

      const res = await similarRequest(viewer, {
        category: 'food',
        messId: north.id,
        meal: 'lunch',
      });

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].id).toBe(lunch.id);
      expect(res.body[0].supporterCount).toBe(0);
      expect(res.body[0].isSupporter).toBe(false);
    },
    TIMEOUT,
  );

  it(
    'returns no description, room or names in a summary',
    async () => {
      const viewer = await makeUser('resident');
      const reporter = await makeUser('resident', { name: 'Secret Reporter' });
      const owner = await makeUser('warden', { name: 'Owner Warden' });
      const place = await makeLocation({ block: 'Block A', floor: '2', room: 'ROOM-ZZ212' });
      const incident = await makeIncident({
        category: 'plumbing',
        description: 'Private description text',
        location_id: place.id,
        owner_id: owner.id,
        created_by: reporter.id,
      });
      await makeAssignment(incident.id, { workerName: 'Worker Person' });

      const res = await similarRequest(viewer, { category: 'plumbing', locationId: place.id });

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      const item = res.body[0];
      expect(item.description).toBe('');
      expect(item.locationId).toBeNull();
      expect(item.locationText).toBe('Block A, Floor 2');
      expect(item.ownerName).toBeNull();
      expect(item.workerName).toBeNull();
      expect(item.reporterName).toBeNull();

      const raw = JSON.stringify(res.body);
      expect(raw).not.toContain('Private description text');
      expect(raw).not.toContain('ROOM-ZZ212');
      expect(raw).not.toContain('Secret Reporter');
      expect(raw).not.toContain('Owner Warden');
      expect(raw).not.toContain('Worker Person');
    },
    TIMEOUT,
  );

  it(
    'excludes old and closed incidents',
    async () => {
      const viewer = await makeUser('resident');
      const place = await makeLocation({ block: 'Block A', floor: '1', room: '101' });
      const day = 24 * 60 * 60 * 1000;
      const recent = await makeIncident({
        category: 'plumbing',
        location_id: place.id,
        occurred_at: new Date(Date.now() - 2 * day).toISOString(),
      });
      const fresh = await makeIncident({
        category: 'plumbing',
        location_id: place.id,
        occurred_at: new Date(Date.now() - 13 * day).toISOString(),
      });
      await makeIncident({
        category: 'plumbing',
        location_id: place.id,
        occurred_at: new Date(Date.now() - 15 * day).toISOString(),
      });
      await makeIncident(
        { category: 'plumbing', location_id: place.id },
        { status: 'verified_closed' },
      );
      await makeIncident(
        { category: 'plumbing', location_id: place.id },
        { status: 'closed_unverified' },
      );

      const res = await similarRequest(viewer, { category: 'plumbing', locationId: place.id });

      expect(res.status).toBe(200);
      const ids = res.body.map((item: { id: string }) => item.id);
      expect(ids.sort()).toEqual([recent.id, fresh.id].sort());
    },
    TIMEOUT,
  );

  it(
    'returns nothing without a locationId or both messId and meal',
    async () => {
      const viewer = await makeUser('resident');
      const place = await makeLocation({ block: 'Block A', floor: '1', room: '101' });
      const mess = await makeMess('North Mess');
      await makeIncident({ category: 'plumbing', location_id: place.id });
      await makeIncident({ category: 'food', mess_id: mess.id, meal: 'lunch' });

      const categoryOnly = await similarRequest(viewer, { category: 'plumbing' });
      expect(categoryOnly.status).toBe(200);
      expect(categoryOnly.body).toEqual([]);

      const messOnly = await similarRequest(viewer, { category: 'food', messId: mess.id });
      expect(messOnly.status).toBe(200);
      expect(messOnly.body).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'counts supporters and returns an empty list when nothing matches',
    async () => {
      const viewer = await makeUser('resident');
      const other = await makeUser('resident');
      const place = await makeLocation();
      const incident = await makeIncident({
        category: 'internet',
        location_id: place.id,
        created_by: other.id,
      });
      await supportRequest(viewer, incident.id);

      const hit = await similarRequest(viewer, { category: 'internet', locationId: place.id });
      expect(hit.status).toBe(200);
      expect(hit.body).toHaveLength(1);
      expect(hit.body[0].supporterCount).toBe(1);
      expect(hit.body[0].isSupporter).toBe(true);

      const miss = await similarRequest(viewer, { category: 'furniture', locationId: place.id });
      expect(miss.status).toBe(200);
      expect(miss.body).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'allows residents only: warden gets 403, no session gets 401',
    async () => {
      const warden = await makeUser('warden');

      expect((await similarRequest(warden, { category: 'plumbing' })).status).toBe(403);
      expect((await agentFor(await makeUser('admin')).get('/api/community/similar?category=plumbing')).status).toBe(
        403,
      );
      expect((await request(app).get('/api/community/similar?category=plumbing')).status).toBe(401);
    },
    TIMEOUT,
  );

  it(
    'validates the query with 422',
    async () => {
      const viewer = await makeUser('resident');

      expect((await similarRequest(viewer, { category: 'unknown' })).status).toBe(422);
      expect((await similarRequest(viewer, {})).status).toBe(422);
      expect(
        (await similarRequest(viewer, { category: 'plumbing', locationId: 'not-a-uuid' })).status,
      ).toBe(422);
      expect((await similarRequest(viewer, { category: 'food', meal: 'brunch' })).status).toBe(422);
    },
    TIMEOUT,
  );
});
