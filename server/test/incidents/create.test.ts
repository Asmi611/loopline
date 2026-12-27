import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { events } from '../../src/core/events.js';
import { asUser, makeLocation, makeMess, makeUser, resetDb } from '../factories.js';
import type { TestUser } from '../factories.js';

const REPORT_TIMEOUT = 30_000;
const SLOW_TIMEOUT = 90_000;

// Count 'incident.created' emissions for the whole file, then clear between tests.
const created: string[] = [];
events.on('incident.created', (payload) => {
  created.push(payload.incidentId);
});

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

const validBody = {
  category: 'plumbing',
  severity: 'medium',
  description: 'The tap in my room is broken',
};

function postReport(
  user: TestUser,
  body: Record<string, unknown> = validBody,
  key: string | null = randomUUID(),
) {
  const req = agentFor(user).post('/api/incidents');
  if (key !== null) req.set('Idempotency-Key', key);
  return req.send(body);
}

async function incidentCount(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>('select count(*)::int as n from incidents');
  return rows[0]?.n ?? -1;
}

async function eventCount(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>('select count(*)::int as n from incident_events');
  return rows[0]?.n ?? -1;
}

async function theatre(): Promise<{
  resident: TestUser;
  other: TestUser;
  location: { id: string };
  mess: { id: string };
}> {
  return {
    resident: await makeUser('resident'),
    other: await makeUser('resident'),
    location: await makeLocation({ block: 'Block A', floor: '2', room: '214' }),
    mess: await makeMess(),
  };
}

describe('POST /api/incidents', () => {
  beforeEach(async () => {
    await resetDb();
    created.length = 0;
  }, 60_000);

  it(
    'creates an incident and one created event for a resident',
    async () => {
      const { resident, location, mess } = await theatre();

      const res = await postReport(resident, {
        category: 'food',
        severity: 'high',
        description: '  Lunch had a hair in it  ',
        locationId: location.id,
        messId: mess.id,
        meal: 'lunch',
      });

      expect(res.status).toBe(201);
      expect(res.body.id).toBeTypeOf('string');
      expect(res.body.code).toBeTypeOf('number');
      expect(res.body.category).toBe('food');
      expect(res.body.severity).toBe('high');
      // Trimmed before the length check.
      expect(res.body.description).toBe('Lunch had a hair in it');
      expect(res.body.locationId).toBe(location.id);
      expect(res.body.messId).toBe(mess.id);
      expect(res.body.meal).toBe('lunch');
      expect(res.body.status).toBe('open');
      expect(res.body.version).toBe(1);
      expect(res.body.isReporter).toBe(true);
      expect(res.body.reporterName).toBe(resident.name);
      expect(res.body.occurredAt).toBeTypeOf('string');
      expect(res.body.createdAt).toBeTypeOf('string');

      expect(await incidentCount()).toBe(1);
      const rows = await pool.query(
        'select action, actor_role, actor_label, old_state, new_state from incident_events',
      );
      expect(rows.rowCount).toBe(1);
      expect(rows.rows[0]).toEqual({
        action: 'created',
        actor_role: 'resident',
        actor_label: 'Resident',
        old_state: null,
        new_state: 'open',
      });
      expect(created).toEqual([res.body.id]);
    },
    REPORT_TIMEOUT,
  );

  it(
    'stores no mess and no meal for a non-food category',
    async () => {
      const { resident, mess } = await theatre();

      const res = await postReport(resident, {
        ...validBody,
        // A client may send these by mistake. They must not be stored.
        messId: mess.id,
        meal: 'dinner',
      });

      expect(res.status).toBe(201);
      expect(res.body.messId).toBeNull();
      expect(res.body.meal).toBeNull();

      const row = await pool.query('select mess_id, meal from incidents where id = $1', [res.body.id]);
      expect(row.rows[0]).toEqual({ mess_id: null, meal: null });
    },
    REPORT_TIMEOUT,
  );

  it(
    'ignores client-sent status, owner, createdBy and version fields',
    async () => {
      const { resident, other } = await theatre();
      const warden = await makeUser('warden');

      const res = await postReport(resident, {
        ...validBody,
        status: 'verified_closed',
        ownerId: warden.id,
        createdBy: other.id,
        version: 99,
        reopenCount: 4,
        flagged: true,
        code: 7,
      });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('open');
      expect(res.body.version).toBe(1);
      expect(res.body.reopenCount).toBe(0);
      expect(res.body.flagged).toBe(false);

      const row = await pool.query(
        'select created_by, owner_id, status, version from incidents where id = $1',
        [res.body.id],
      );
      expect(row.rows[0]).toEqual({
        created_by: resident.id,
        owner_id: null,
        status: 'open',
        version: 1,
      });
    },
    REPORT_TIMEOUT,
  );

  it(
    'returns 400 when the Idempotency-Key header is missing',
    async () => {
      const { resident } = await theatre();

      const res = await postReport(resident, validBody, null);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(await incidentCount()).toBe(0);
      expect(await eventCount()).toBe(0);
      expect(created).toEqual([]);
    },
    REPORT_TIMEOUT,
  );

  it(
    'returns 200 with the same incident for a sequential repeat',
    async () => {
      const { resident } = await theatre();
      const key = randomUUID();

      const first = await postReport(resident, validBody, key);
      const second = await postReport(resident, { ...validBody, description: 'A different text here' }, key);

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.body.id).toBe(first.body.id);
      expect(second.body.description).toBe(first.body.description);
      expect(await incidentCount()).toBe(1);
      expect(await eventCount()).toBe(1);
      // Emitted once: never on a repeat.
      expect(created).toEqual([first.body.id]);
    },
    REPORT_TIMEOUT,
  );

  it(
    'handles two parallel requests with the same key as one incident',
    async () => {
      const { resident } = await theatre();
      const key = randomUUID();

      const [first, second] = await Promise.all([
        postReport(resident, validBody, key),
        postReport(resident, validBody, key),
      ]);

      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([200, 201]);
      expect(first.body.id).toBe(second.body.id);
      expect(await incidentCount()).toBe(1);
      expect(await eventCount()).toBe(1);
      expect(created).toHaveLength(1);
    },
    SLOW_TIMEOUT,
  );

  it(
    'allows the same key for a different resident (key is per user)',
    async () => {
      const { resident, other } = await theatre();
      const key = randomUUID();

      const first = await postReport(resident, validBody, key);
      const second = await postReport(other, validBody, key);

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.body.id).not.toBe(first.body.id);
      expect(await incidentCount()).toBe(2);
    },
    REPORT_TIMEOUT,
  );

  it(
    'limits one resident to 10 reports and still lets another resident on the same IP report',
    async () => {
      const { resident, other } = await theatre();

      for (let i = 0; i < 10; i += 1) {
        const res = await postReport(resident, validBody, randomUUID());
        expect(res.status, `request ${i + 1} should pass`).toBe(201);
      }

      const limited = await postReport(resident, validBody, randomUUID());
      expect(limited.status).toBe(429);
      expect(limited.body.error).toEqual({
        code: 'RATE_LIMITED',
        message: 'Too many requests. Wait and try again.',
      });

      // Same IP (the test client), different user: not limited.
      const fresh = await postReport(other, validBody, randomUUID());
      expect(fresh.status).toBe(201);

      expect(await incidentCount()).toBe(11);
    },
    SLOW_TIMEOUT,
  );
});

describe('POST /api/incidents access rules', () => {
  beforeEach(async () => {
    await resetDb();
    created.length = 0;
  }, 60_000);

  it(
    'rejects a request with no session',
    async () => {
      const res = await request(app)
        .post('/api/incidents')
        .set('Idempotency-Key', randomUUID())
        .send(validBody);

      expect(res.status).toBe(401);
      expect(await incidentCount()).toBe(0);
    },
    REPORT_TIMEOUT,
  );

  it.each(['warden', 'admin'] as const)(
    'rejects a %s with 403',
    async (role) => {
      const staff = await makeUser(role);

      const res = await postReport(staff, validBody);

      expect(res.status).toBe(403);
      expect(await incidentCount()).toBe(0);
      expect(await eventCount()).toBe(0);
    },
    REPORT_TIMEOUT,
  );
});

describe('POST /api/incidents validation', () => {
  beforeEach(async () => {
    await resetDb();
    created.length = 0;
  }, 60_000);

  const tooOld = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000).toISOString();
  const inFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const unknownId = randomUUID();

  const cases: Array<{ name: string; body: Record<string, unknown> }> = [
    { name: 'an unknown category', body: { ...validBody, category: 'weather' } },
    { name: 'a missing category', body: { severity: 'low', description: 'The tap is broken' } },
    { name: 'an unknown severity', body: { ...validBody, severity: 'urgent' } },
    { name: 'a description shorter than 5 characters', body: { ...validBody, description: 'abcd' } },
    {
      name: 'a description longer than 1000 characters',
      body: { ...validBody, description: 'x'.repeat(1001) },
    },
    {
      name: 'a description that is only spaces',
      body: { ...validBody, description: '      ' },
    },
    { name: 'a food report with no messId', body: { category: 'food', meal: 'lunch', description: 'Food was cold today' } },
    {
      name: 'a food report with no meal',
      body: { category: 'food', messId: unknownId, description: 'Food was cold today' },
    },
    { name: 'an occurredAt in the future', body: { ...validBody, occurredAt: inFuture } },
    { name: 'an occurredAt older than 7 days', body: { ...validBody, occurredAt: tooOld } },
    { name: 'an occurredAt that is not a date', body: { ...validBody, occurredAt: 'yesterday' } },
    { name: 'an unknown locationId', body: { ...validBody, locationId: unknownId } },
    { name: 'a malformed locationId', body: { ...validBody, locationId: 'block-a-floor-2' } },
    { name: 'a malformed messId', body: { ...validBody, messId: 'north-mess' } },
    { name: 'an unknown messId on a food report', body: { category: 'food', messId: unknownId, meal: 'dinner', description: 'Food was cold today' } },
  ];

  it.each(cases)(
    'rejects $name with 422 and writes nothing',
    async ({ body }) => {
      const resident = await makeUser('resident');

      const res = await postReport(resident, body);

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION');
      expect(await incidentCount()).toBe(0);
      expect(await eventCount()).toBe(0);
      expect(created).toEqual([]);
    },
    REPORT_TIMEOUT,
  );

  it(
    'accepts an occurredAt just under 7 days old',
    async () => {
      const resident = await makeUser('resident');
      const justInside = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();

      const res = await postReport(resident, { ...validBody, occurredAt: justInside });

      expect(res.status).toBe(201);
      expect(res.body.occurredAt).toBe(justInside);
    },
    REPORT_TIMEOUT,
  );
});
