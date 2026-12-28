import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app.js';
import { asUser, makeIncident, makeUser, resetDb } from '../factories.js';
import type { TestUser } from '../factories.js';

const TIMEOUT = 30_000;

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

function supportRequest(user: TestUser, incidentId: string) {
  return agentFor(user).post(`/api/community/incidents/${incidentId}/support`).send({});
}

function uploadRequest(user: TestUser, incidentId: string) {
  return agentFor(user)
    .post(`/api/attachments/incidents/${incidentId}`)
    .attach('photo', JPEG, { filename: 'photo.jpg', contentType: 'image/jpeg' });
}

beforeEach(async () => {
  await resetDb();
}, 60_000);

describe('per-user rate limits', () => {
  it(
    'limits support to 30 per user per 10 minutes and does not block another user',
    async () => {
      const reporter = await makeUser('resident');
      const first = await makeUser('resident');
      const second = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      for (let i = 0; i < 30; i += 1) {
        const res = await supportRequest(first, incident.id);
        expect(res.status).toBe(200);
      }

      const limited = await supportRequest(first, incident.id);
      expect(limited.status).toBe(429);
      expect(limited.body.error.code).toBe('RATE_LIMITED');
      expect(limited.body.error.message).toBe(
        'Too many support taps. Wait a few minutes and try again.',
      );

      const other = await supportRequest(second, incident.id);
      expect(other.status).toBe(200);
      expect(other.body.supporterCount).toBe(2);
    },
    TIMEOUT,
  );

  it(
    'limits photo uploads to 10 per user per 10 minutes and does not block another user',
    async () => {
      const first = await makeUser('resident');
      const second = await makeUser('resident');
      const firstIncident = await makeIncident({ created_by: first.id });
      const secondIncident = await makeIncident({ created_by: second.id });

      // The first 3 uploads succeed (201). Later ones hit the 3-photo cap (409),
      // but every request still counts toward the rate limit.
      for (let i = 0; i < 10; i += 1) {
        const res = await uploadRequest(first, firstIncident.id);
        expect(res.status).not.toBe(429);
      }

      const limited = await uploadRequest(first, firstIncident.id);
      expect(limited.status).toBe(429);
      expect(limited.body.error.code).toBe('RATE_LIMITED');
      expect(limited.body.error.message).toBe(
        'Too many photo uploads. Wait a few minutes and try again.',
      );

      const other = await uploadRequest(second, secondIncident.id);
      expect(other.status).toBe(201);
    },
    TIMEOUT,
  );
});
