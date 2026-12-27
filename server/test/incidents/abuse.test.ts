import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { asUser, makeIncident, makeLocation, makeUser, resetDb } from '../factories.js';
import type { TestUser } from '../factories.js';

const SLOW_TIMEOUT = 90_000;

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

let keySeq = 0;
function newKey(): string {
  keySeq += 1;
  return `abuse-${keySeq}-${randomUUID().slice(0, 8)}`;
}

interface Row {
  status: string;
  version: number;
  created_by: string;
  owner_id: string | null;
  reopen_count: number;
  flagged: boolean;
  code: number;
  description: string;
}

async function rowOf(incidentId: string): Promise<Row> {
  const { rows } = await pool.query<Row>(
    `select status, version, created_by, owner_id, reopen_count, flagged, code, description
     from incidents where id = $1`,
    [incidentId],
  );
  const row = rows[0];
  if (!row) throw new Error('Incident row missing');
  return row;
}

async function adminCloseEvents(incidentId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from incident_events
     where incident_id = $1 and action = 'admin_close'`,
    [incidentId],
  );
  return rows[0]?.n ?? -1;
}

/*
 * Attack: another resident tries to reach incidents that are not theirs, and to
 * smuggle fields the API must never accept. Each test is one attack.
 */
describe('incident routes under attack', () => {
  beforeEach(async () => {
    await resetDb();
  }, 60_000);

  describe('ID guessing', () => {
    it(
      'gives 404 for malformed and unknown ids, on detail and events',
      async () => {
        const attacker = await makeUser('resident');
        const agent = agentFor(attacker);

        // '/' with no id is the list route (see the query tests), not this route.
        for (const id of ['not-a-uuid', randomUUID(), '1', 'null', '0']) {
          const detail = await agent.get(`/api/incidents/${id}`);
          expect(detail.status).toBe(404);
          expect(detail.body.error.code).toBe('NOT_FOUND');

          const events = await agent.get(`/api/incidents/${id}/events`);
          expect(events.status).toBe(404);
          expect(events.body.error.code).toBe('NOT_FOUND');
        }
      },
      SLOW_TIMEOUT,
    );

    it(
      'gives another resident a summary with no description, room or names',
      async () => {
        const reporter = await makeUser('resident', { name: 'Aarav Reporter' });
        const attacker = await makeUser('resident', { name: 'Vyom Attacker' });
        const warden = await makeUser('warden', { name: 'Warden Owner' });
        const location = await makeLocation({ block: 'Block A', floor: '2', room: '214' });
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

        const res = await agentFor(attacker).get(`/api/incidents/${incident.id}`);

        expect(res.status).toBe(200);
        expect(res.body.description).toBe('');
        expect(res.body.locationId).toBeNull();
        expect(res.body.locationText).toBe('Block A, Floor 2');
        expect(String(res.body.locationText)).not.toContain('214');
        expect(res.body.ownerName).toBeNull();
        expect(res.body.workerName).toBeNull();
        expect(res.body.reporterName).toBeNull();
        expect(res.body.flagged).toBe(false);
        expect(res.body.isReporter).toBe(false);

        const events = await agentFor(attacker).get(`/api/incidents/${incident.id}/events`);
        expect(events.status).toBe(404);
      },
      SLOW_TIMEOUT,
    );
  });

  describe('extra body fields', () => {
    it(
      'ignores status, created_by, owner_id, version, reopen_count and code',
      async () => {
        const attacker = await makeUser('resident');
        const other = await makeUser('resident');
        const warden = await makeUser('warden');

        const res = await agentFor(attacker)
          .post('/api/incidents')
          .set('Idempotency-Key', newKey())
          .send({
            category: 'plumbing',
            description: 'The tap leaks badly',
            status: 'verified_closed',
            created_by: other.id,
            owner_id: warden.id,
            version: 9,
            reopen_count: 5,
            code: 42,
            flagged: true,
          });

        expect(res.status).toBe(201);
        expect(res.body.status).toBe('open');
        expect(res.body.version).toBe(1);
        expect(res.body.ownerName).toBeNull();
        expect(res.body.reopenCount).toBe(0);
        expect(res.body.flagged).toBe(false);

        const row = await rowOf(res.body.id);
        expect(row.status).toBe('open');
        expect(row.version).toBe(1);
        expect(row.created_by).toBe(attacker.id);
        expect(row.owner_id).toBeNull();
        expect(row.reopen_count).toBe(0);
        expect(row.flagged).toBe(false);
        expect(row.code).not.toBe(42);
      },
      SLOW_TIMEOUT,
    );
  });

  describe('sizes and parsing', () => {
    it(
      'rejects a 5000 character description with 422',
      async () => {
        const attacker = await makeUser('resident');
        const res = await agentFor(attacker)
          .post('/api/incidents')
          .set('Idempotency-Key', newKey())
          .send({ category: 'plumbing', description: 'x'.repeat(5000) });

        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION');
      },
      SLOW_TIMEOUT,
    );

    // Finding: express.json() rejects broken or oversized JSON with an error that is
    // not an AppError, so core/errors.ts answers 500. A 400 (bad JSON) or 413 (too
    // large) is correct. The fix is in the hot file core/errors.ts, so no test here.
    it.todo('broken JSON must give 400 JSON, not 500 (core/errors.ts)');
    it.todo('a body over 100 KB must give 413 JSON, not 500 (core/errors.ts)');
  });

  describe('text content', () => {
    it(
      'stores a script tag as plain text and returns it as text',
      async () => {
        const attacker = await makeUser('resident');
        const description = '<script>alert(1)</script> The tap leaks badly';

        const res = await agentFor(attacker)
          .post('/api/incidents')
          .set('Idempotency-Key', newKey())
          .send({ category: 'plumbing', description });

        expect(res.status).toBe(201);
        expect(res.headers['content-type']).toContain('application/json');
        expect(typeof res.body.description).toBe('string');
        expect(res.body.description).toBe(description);
        expect(await rowOf(res.body.id)).toMatchObject({ description });
      },
      SLOW_TIMEOUT,
    );

    it(
      'rejects a NUL character in the description with 422',
      async () => {
        const attacker = await makeUser('resident');
        const res = await agentFor(attacker)
          .post('/api/incidents')
          .set('Idempotency-Key', newKey())
          .send({ category: 'plumbing', description: 'The tap leaks\u0000 badly' });

        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION');
      },
      SLOW_TIMEOUT,
    );

    it(
      'rejects a NUL character in the admin-close reason with 422',
      async () => {
        const reporter = await makeUser('resident');
        const admin = await makeUser('admin');
        const incident = await makeIncident({ created_by: reporter.id });

        const res = await agentFor(admin)
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send({ version: incident.version, reason: 'Closed\u0000 by admin' });

        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION');
        expect((await rowOf(incident.id)).status).toBe('open');
      },
      SLOW_TIMEOUT,
    );

    it(
      'keeps normal newlines and tabs in a description',
      async () => {
        const attacker = await makeUser('resident');
        const description = 'Line one\nLine two\tand a tab stays';

        const res = await agentFor(attacker)
          .post('/api/incidents')
          .set('Idempotency-Key', newKey())
          .send({ category: 'plumbing', description });

        expect(res.status).toBe(201);
        expect(res.body.description).toBe(description);
        expect(await rowOf(res.body.id)).toMatchObject({ description });
      },
      SLOW_TIMEOUT,
    );
  });

  // A NUL or a raw control character cannot be sent inside an HTTP header by the
  // client, so those header cases are skipped: they are unreachable.
  describe('odd Idempotency-Key values', () => {
    it(
      'rejects a missing key with 400',
      async () => {
        const attacker = await makeUser('resident');
        const res = await agentFor(attacker)
          .post('/api/incidents')
          .send({ category: 'plumbing', description: 'The tap leaks badly' });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      },
      SLOW_TIMEOUT,
    );

    it(
      'rejects a whitespace-only key and a 201 character key with 400',
      async () => {
        const attacker = await makeUser('resident');
        const body = { category: 'plumbing', description: 'The tap leaks badly' };

        const blank = await agentFor(attacker)
          .post('/api/incidents')
          .set('Idempotency-Key', '   ')
          .send(body);
        expect(blank.status).toBe(400);
        expect(blank.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

        const long = await agentFor(attacker)
          .post('/api/incidents')
          .set('Idempotency-Key', 'k'.repeat(201))
          .send(body);
        expect(long.status).toBe(400);
        expect(long.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      },
      SLOW_TIMEOUT,
    );

    it(
      'accepts a 200 character key, a long unicode key and a punctuation key',
      async () => {
        const attacker = await makeUser('resident');
        const body = { category: 'plumbing', description: 'The tap leaks badly' };
        const agent = agentFor(attacker);

        const boundary = await agent.post('/api/incidents').set('Idempotency-Key', 'k'.repeat(200)).send(body);
        expect(boundary.status).toBe(201);

        // Latin-1 only: Node refuses to send emoji or other wide characters in a header.
        const unicode = await agent
          .post('/api/incidents')
          .set('Idempotency-Key', 'clé-ñ-ü-2026/12/28 23:59')
          .send(body);
        expect(unicode.status).toBe(201);

        const punctuation = await agent
          .post('/api/incidents')
          .set('Idempotency-Key', "'; drop table incidents; --%0a*")
          .send(body);
        expect(punctuation.status).toBe(201);

        const total = await pool.query<{ n: number }>(
          'select count(*)::int as n from incidents where created_by = $1',
          [attacker.id],
        );
        expect(total.rows[0]?.n).toBe(3);
      },
      SLOW_TIMEOUT,
    );

    it(
      'returns the same incident once for a repeated key, and one row per user',
      async () => {
        const first = await makeUser('resident');
        const second = await makeUser('resident');
        const body = { category: 'plumbing', description: 'The tap leaks badly' };
        const key = newKey();

        const one = await agentFor(first).post('/api/incidents').set('Idempotency-Key', key).send(body);
        const two = await agentFor(first)
          .post('/api/incidents')
          .set('Idempotency-Key', `  ${key}  `)
          .send(body);
        expect(one.status).toBe(201);
        expect(two.status).toBe(200);
        expect(two.body.id).toBe(one.body.id);

        const other = await agentFor(second).post('/api/incidents').set('Idempotency-Key', key).send(body);
        expect(other.status).toBe(201);
        expect(other.body.id).not.toBe(one.body.id);

        const count = await pool.query<{ n: number }>(
          'select count(*)::int as n from incidents where idempotency_key = $1',
          [key],
        );
        expect(count.rows[0]?.n).toBe(2);
      },
      SLOW_TIMEOUT,
    );
  });

  describe('odd query strings', () => {
    it(
      'accepts only mine=1 and ignores unknown keys',
      async () => {
        const attacker = await makeUser('resident');
        const agent = agentFor(attacker);

        for (const query of ['?mine=', '?mine=0', '?mine=1&mine=2', '?mine[]=1', '']) {
          const res = await agent.get(`/api/incidents${query}`);
          expect(res.status).toBe(422);
          expect(res.body.error.code).toBe('VALIDATION');
        }

        const extra = await agent.get('/api/incidents?mine=1&x=1&limit=99999');
        expect(extra.status).toBe(200);
        expect(Array.isArray(extra.body)).toBe(true);
      },
      SLOW_TIMEOUT,
    );
  });

  describe('versions and parallel admin closes', () => {
    it(
      'rejects a stale version and a close of a closed ticket with 409',
      async () => {
        const reporter = await makeUser('resident');
        const admin = await makeUser('admin');
        const incident = await makeIncident({ created_by: reporter.id }, { status: 'assigned' });
        const agent = agentFor(admin);

        const stale = await agent
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send({ version: incident.version - 1, reason: 'Closed by admin' });
        expect(stale.status).toBe(409);
        expect(stale.body.error.code).toBe('VERSION_CONFLICT');

        const ok = await agent
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send({ version: incident.version, reason: 'Closed by admin' });
        expect(ok.status).toBe(200);
        expect(ok.body.status).toBe('closed_unverified');
        expect(ok.body.version).toBe(incident.version + 1);

        const again = await agent
          .post(`/api/incidents/${incident.id}/admin-close`)
          .send({ version: incident.version + 1, reason: 'Closed twice' });
        expect(again.status).toBe(409);
        expect(again.body.error.code).toBe('BAD_STATE');
      },
      SLOW_TIMEOUT,
    );

    it(
      'lets exactly one of two parallel admin closes win',
      async () => {
        const reporter = await makeUser('resident');
        const adminOne = await makeUser('admin');
        const adminTwo = await makeUser('admin');
        const incident = await makeIncident({ created_by: reporter.id }, { status: 'in_progress' });

        const [first, second] = await Promise.all([
          agentFor(adminOne)
            .post(`/api/incidents/${incident.id}/admin-close`)
            .send({ version: incident.version, reason: 'Closed by admin one' }),
          agentFor(adminTwo)
            .post(`/api/incidents/${incident.id}/admin-close`)
            .send({ version: incident.version, reason: 'Closed by admin two' }),
        ]);

        expect([first.status, second.status].sort()).toEqual([200, 409]);
        const loser = first.status === 409 ? first : second;
        expect(loser.body.error.code).toBe('VERSION_CONFLICT');

        const row = await rowOf(incident.id);
        expect(row.status).toBe('closed_unverified');
        expect(row.version).toBe(incident.version + 1);
        expect(await adminCloseEvents(incident.id)).toBe(1);
      },
      SLOW_TIMEOUT,
    );
  });
});
