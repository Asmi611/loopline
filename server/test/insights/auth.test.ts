import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { makeUser, resetDb } from '../factories.js';

describe('auth', () => {
  beforeEach(async () => {
    await resetDb();
  }, 60_000);

  afterAll(async () => {
    await pool.end();
  }, 30_000);

  it('logs in with valid credentials, sets sid cookie flags, and returns /me', async () => {
    const user = await makeUser('resident', { email: 'login-ok@demo.test' });
    const agent = request.agent(app);

    const res = await agent
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password });

    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      id: user.id,
      name: user.name,
      role: 'resident',
      block: user.block,
    });

    const setCookie = res.headers['set-cookie']?.[0] ?? '';
    expect(setCookie).toContain('sid=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Max-Age=86400');
    expect(setCookie).not.toContain('Secure');

    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(user.id);

    const out = await agent.post('/api/auth/logout');
    expect(out.status).toBe(200);

    const meAfter = await agent.get('/api/auth/me');
    expect(meAfter.status).toBe(401);
  });

  it('returns the exact same error for unknown email and wrong password', async () => {
    const user = await makeUser('resident', { email: 'login-fail@demo.test' });

    const unknown = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@demo.test', password: 'wrong' });
    const wrongPw = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'wrong' });

    expect(unknown.status).toBe(401);
    expect(wrongPw.status).toBe(401);
    expect(unknown.body).toEqual(wrongPw.body);
  });

  it('sets Secure cookie flag when NODE_ENV=production and ignores X-Demo-User', async () => {
    const user = await makeUser('warden', { email: 'prod-user@demo.test' });
    const prevEnv = process.env.NODE_ENV;
    const prevStub = process.env.AUTH_STUB;
    try {
      process.env.NODE_ENV = 'production';
      process.env.AUTH_STUB = '1';

      const stubRes = await request(app).get('/api/auth/me').set('X-Demo-User', user.email);
      expect(stubRes.status).toBe(401);

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: user.email, password: user.password });
      expect(loginRes.status).toBe(200);
      const setCookie = loginRes.headers['set-cookie']?.[0] ?? '';
      expect(setCookie).toContain('Secure');
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.AUTH_STUB = prevStub;
    }
  });

  it('rejects cross-origin login and logout requests', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ email: 'a@b.test', password: 'x' });
    expect(res.status).toBe(403);

    const out = await request(app)
      .post('/api/auth/logout')
      .set('Origin', 'https://evil.example');
    expect(out.status).toBe(403);
  });

  it('rate limits login after 10 attempts in 15 minutes', async () => {
    // Earlier tests in this file already made 4 login requests from the test IP.
    for (let i = 0; i < 6; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'missing@demo.test', password: 'wrong' });
      expect(res.status).toBe(401);
    }
    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ email: 'missing@demo.test', password: 'wrong' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });
});
