import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app.js';
import { signSession } from '../../src/core/auth.js';
import { pool } from '../../src/core/db.js';
import { makeIncident, makeUser, resetDb } from '../factories.js';
import type { TestUser } from '../factories.js';

const SLOW_TIMEOUT = 90_000;

// Saved once, before any test touches them, so afterEach can put the real values back.
const SAVED_ENV = {
  AUTH_STUB: process.env.AUTH_STUB,
  NODE_ENV: process.env.NODE_ENV,
};

function restoreEnv(name: 'AUTH_STUB' | 'NODE_ENV'): void {
  const value = SAVED_ENV[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function setEnv(name: 'AUTH_STUB' | 'NODE_ENV', value: string): Promise<void> {
  process.env[name] = value;
}

interface Fixture {
  cookieUser: TestUser;
  headerUser: TestUser;
  cookieIncidentId: string;
  headerIncidentId: string;
}

let data: Fixture;

/** All test data is created here, while NODE_ENV and AUTH_STUB still have their normal values. */
async function buildFixture(): Promise<Fixture> {
  const cookieUser = await makeUser('resident');
  const headerUser = await makeUser('resident');
  const cookieIncident = await makeIncident({ created_by: cookieUser.id });
  const headerIncident = await makeIncident({ created_by: headerUser.id });
  return {
    cookieUser,
    headerUser,
    cookieIncidentId: cookieIncident.id,
    headerIncidentId: headerIncident.id,
  };
}

describe('stub auth precedence', () => {
  beforeEach(async () => {
    await resetDb();
    // The pool keeps the connection string it got at import, so it can never move to DATABASE_URL.
    expect(pool.options.connectionString).toBe(process.env.TEST_DATABASE_URL);
    expect(process.env.TEST_DATABASE_URL).not.toBe(process.env.DATABASE_URL);
    data = await buildFixture();
  }, 60_000);

  afterEach(() => {
    restoreEnv('AUTH_STUB');
    restoreEnv('NODE_ENV');
  });

  it(
    'lets the demo header beat the cookie in stub mode',
    async () => {
      await setEnv('AUTH_STUB', '1');
      await setEnv('NODE_ENV', 'test');

      // Only the request runs while the env values are changed.
      const res = await request(app)
        .get('/api/incidents?mine=1')
        .set('Cookie', `sid=${signSession(data.cookieUser.id)}`)
        .set('X-Demo-User', data.headerUser.email);

      expect(res.status).toBe(200);
      expect(res.body.map((i: { id: string }) => i.id)).toEqual([data.headerIncidentId]);
    },
    SLOW_TIMEOUT,
  );

  it(
    'uses the cookie when there is no demo header',
    async () => {
      await setEnv('AUTH_STUB', '1');
      await setEnv('NODE_ENV', 'test');

      const res = await request(app)
        .get('/api/incidents?mine=1')
        .set('Cookie', `sid=${signSession(data.cookieUser.id)}`);

      expect(res.status).toBe(200);
      expect(res.body.map((i: { id: string }) => i.id)).toEqual([data.cookieIncidentId]);
    },
    SLOW_TIMEOUT,
  );

  it(
    'ignores the demo header when NODE_ENV is production',
    async () => {
      await setEnv('AUTH_STUB', '1');
      await setEnv('NODE_ENV', 'production');

      const res = await request(app)
        .get('/api/incidents?mine=1')
        .set('X-Demo-User', data.headerUser.email);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    },
    SLOW_TIMEOUT,
  );

  it(
    'ignores the demo header when AUTH_STUB is unset',
    async () => {
      delete process.env.AUTH_STUB;
      await setEnv('NODE_ENV', 'test');
      expect(process.env.AUTH_STUB).toBeUndefined();

      const res = await request(app)
        .get('/api/incidents?mine=1')
        .set('X-Demo-User', data.headerUser.email);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    },
    SLOW_TIMEOUT,
  );

  it(
    'falls back to the cookie when the demo header names an unknown email',
    async () => {
      await setEnv('AUTH_STUB', '1');
      await setEnv('NODE_ENV', 'test');

      const res = await request(app)
        .get('/api/incidents?mine=1')
        .set('Cookie', `sid=${signSession(data.cookieUser.id)}`)
        .set('X-Demo-User', 'ghost-not-a-user@demo.test');

      expect(res.status).toBe(200);
      expect(res.body.map((i: { id: string }) => i.id)).toEqual([data.cookieIncidentId]);
    },
    SLOW_TIMEOUT,
  );
});
