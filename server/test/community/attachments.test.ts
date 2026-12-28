import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { asUser, makeIncident, makeUser, resetDb } from '../factories.js';
import type { TestUser } from '../factories.js';

const TIMEOUT = 30_000;

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]),
]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from([0x56, 0x50, 0x38, 0x20]),
]);

function agentFor(user: TestUser) {
  return asUser(request.agent(app), user);
}

function uploadRequest(user: TestUser, incidentId: string, data: Buffer, filename = 'photo.jpg') {
  return agentFor(user)
    .post(`/api/attachments/incidents/${incidentId}`)
    .attach('photo', data, { filename, contentType: 'application/octet-stream' });
}

function listRequest(user: TestUser, incidentId: string) {
  return agentFor(user).get(`/api/attachments/incidents/${incidentId}`);
}

function fileRequest(user: TestUser, attachmentId: string) {
  return agentFor(user).get(`/api/attachments/${attachmentId}`);
}

async function addSupporter(incidentId: string, userId: string): Promise<void> {
  await pool.query(
    'insert into incident_supporters (incident_id, user_id) values ($1, $2)',
    [incidentId, userId],
  );
}

async function attachmentCount(incidentId: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    'select count(*)::int as count from attachments where incident_id = $1',
    [incidentId],
  );
  return rows[0]?.count ?? 0;
}

beforeEach(async () => {
  await resetDb();
}, 60_000);

describe('POST /api/attachments/incidents/:id', () => {
  it(
    'accepts JPEG, PNG and WebP bytes and stores the mime from magic bytes',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      const cases: Array<[Buffer, string, string]> = [
        [JPEG, 'photo.png', 'image/jpeg'],
        [PNG, 'photo.jpg', 'image/png'],
        [WEBP, 'photo.jpg', 'image/webp'],
      ];
      for (const [data, name, expectedMime] of cases) {
        const res = await uploadRequest(reporter, incident.id, data, name);
        expect(res.status).toBe(201);
        expect(res.body.mime).toBe(expectedMime);
        expect(res.body.size).toBe(data.length);
        expect(typeof res.body.id).toBe('string');
        expect(res.body.data).toBeUndefined();
      }

      const { rows } = await pool.query<{ mime: string }>(
        'select mime from attachments where incident_id = $1 order by mime',
        [incident.id],
      );
      expect(rows.map((r) => r.mime)).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    },
    TIMEOUT,
  );

  it(
    'rejects a fake image, an oversize file, a missing file and a wrong field',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      const fake = await uploadRequest(
        reporter,
        incident.id,
        Buffer.from('this is only text'),
        'photo.jpg',
      );
      expect(fake.status).toBe(422);
      expect(fake.body.error.code).toBe('VALIDATION');

      const big = Buffer.concat([JPEG, Buffer.alloc(2 * 1024 * 1024)]);
      const oversize = await uploadRequest(reporter, incident.id, big);
      expect(oversize.status).toBe(413);

      const missing = await agentFor(reporter)
        .post(`/api/attachments/incidents/${incident.id}`)
        .field('note', 'x');
      expect(missing.status).toBe(422);

      const wrongField = await agentFor(reporter)
        .post(`/api/attachments/incidents/${incident.id}`)
        .attach('file', JPEG, { filename: 'photo.jpg', contentType: 'image/jpeg' });
      expect(wrongField.status).toBe(422);

      expect(await attachmentCount(incident.id)).toBe(0);
    },
    TIMEOUT,
  );

  it(
    'allows at most 3 photos per incident',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      for (let i = 0; i < 3; i += 1) {
        const res = await uploadRequest(reporter, incident.id, JPEG);
        expect(res.status).toBe(201);
      }
      const fourth = await uploadRequest(reporter, incident.id, JPEG);
      expect(fourth.status).toBe(409);
      expect(fourth.body.error.code).toBe('BAD_STATE');
      expect(await attachmentCount(incident.id)).toBe(3);
    },
    TIMEOUT,
  );

  it(
    'never lets parallel uploads go over 3',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });

      const results = await Promise.all(
        Array.from({ length: 6 }, () => uploadRequest(reporter, incident.id, JPEG)),
      );
      const created = results.filter((res) => res.status === 201);
      const refused = results.filter((res) => res.status === 409);

      expect(created).toHaveLength(3);
      expect(refused).toHaveLength(3);
      expect(await attachmentCount(incident.id)).toBe(3);
    },
    TIMEOUT,
  );

  it(
    'rejects uploads on closed incidents with 409',
    async () => {
      for (const status of ['verified_closed', 'closed_unverified'] as const) {
        await resetDb();
        const author = await makeUser('resident');
        const incident = await makeIncident({ created_by: author.id }, { status });
        const res = await uploadRequest(author, incident.id, JPEG);
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('BAD_STATE');
        expect(await attachmentCount(incident.id)).toBe(0);
      }
    },
    TIMEOUT,
  );
});

describe('photo visibility', () => {
  it(
    'lets the reporter and supporters upload and view, but not unrelated residents',
    async () => {
      const reporter = await makeUser('resident');
      const supporter = await makeUser('resident');
      const unrelated = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });
      await addSupporter(incident.id, supporter.id);

      const uploaded = await uploadRequest(reporter, incident.id, JPEG);
      expect(uploaded.status).toBe(201);
      const photoId = uploaded.body.id as string;

      const second = await uploadRequest(supporter, incident.id, PNG);
      expect(second.status).toBe(201);

      // Unrelated resident learns nothing: 404 on list, file and upload.
      const list404 = await listRequest(unrelated, incident.id);
      expect(list404.status).toBe(404);
      const file404 = await fileRequest(unrelated, photoId);
      expect(file404.status).toBe(404);
      const upload404 = await uploadRequest(unrelated, incident.id, JPEG);
      expect(upload404.status).toBe(404);
      expect(await attachmentCount(incident.id)).toBe(2);

      // Reporter and supporter can see the metadata and bytes.
      for (const viewer of [reporter, supporter]) {
        const list = await listRequest(viewer, incident.id);
        expect(list.status).toBe(200);
        expect(list.body).toHaveLength(2);
        for (const item of list.body) {
          expect(item.data).toBeUndefined();
          expect(typeof item.id).toBe('string');
          expect(typeof item.mime).toBe('string');
          expect(typeof item.size).toBe('number');
          expect(typeof item.createdAt).toBe('string');
        }
        const file = await fileRequest(viewer, photoId);
        expect(file.status).toBe(200);
        expect(file.headers['content-type']).toContain('image/jpeg');
        expect(file.headers['x-content-type-options']).toBe('nosniff');
        expect(file.headers['cache-control']).toBe('private, no-store');
      }
    },
    TIMEOUT,
  );

  it(
    'lets wardens and admins view but not upload',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });
      const uploaded = await uploadRequest(reporter, incident.id, JPEG);
      const photoId = uploaded.body.id as string;

      for (const staffRole of ['warden', 'admin'] as const) {
        const staff = await makeUser(staffRole);
        const list = await listRequest(staff, incident.id);
        expect(list.status).toBe(200);
        expect(list.body).toHaveLength(1);
        const file = await fileRequest(staff, photoId);
        expect(file.status).toBe(200);
        expect(Buffer.compare(file.body as Buffer, JPEG)).toBe(0);

        const upload = await uploadRequest(staff, incident.id, JPEG);
        expect(upload.status).toBe(403);
      }
      expect(await attachmentCount(incident.id)).toBe(1);
    },
    TIMEOUT,
  );

  it(
    'gives 401 without a session and 404 for malformed or unknown ids',
    async () => {
      const reporter = await makeUser('resident');
      const incident = await makeIncident({ created_by: reporter.id });
      const uploaded = await uploadRequest(reporter, incident.id, JPEG);
      const photoId = uploaded.body.id as string;

      expect((await request(app).get(`/api/attachments/incidents/${incident.id}`)).status).toBe(401);
      expect((await request(app).get(`/api/attachments/${photoId}`)).status).toBe(401);
      expect(
        (await request(app).post(`/api/attachments/incidents/${incident.id}`)).status,
      ).toBe(401);

      expect((await listRequest(reporter, 'not-a-uuid')).status).toBe(404);
      expect((await listRequest(reporter, randomUUID())).status).toBe(404);
      expect((await fileRequest(reporter, 'not-a-uuid')).status).toBe(404);
      expect((await fileRequest(reporter, randomUUID())).status).toBe(404);
      expect((await uploadRequest(reporter, 'not-a-uuid', JPEG)).status).toBe(404);
      expect((await uploadRequest(reporter, randomUUID(), JPEG)).status).toBe(404);

      const warden = await makeUser('warden');
      expect((await listRequest(warden, randomUUID())).status).toBe(404);
    },
    TIMEOUT,
  );

  it(
    'keeps photos readable for supporters after the incident closes',
    async () => {
      const reporter = await makeUser('resident');
      const supporter = await makeUser('resident');
      const incident = await makeIncident(
        { created_by: reporter.id },
        { status: 'verified_closed' },
      );
      await addSupporter(incident.id, supporter.id);
      const inserted = await pool.query<{ id: string }>(
        `insert into attachments (incident_id, uploader_id, mime, size, data)
         values ($1, $2, 'image/jpeg', $3, $4) returning id`,
        [incident.id, reporter.id, JPEG.length, JPEG],
      );
      const photoId = inserted.rows[0]?.id as string;

      const list = await listRequest(supporter, incident.id);
      expect(list.status).toBe(200);
      expect(list.body).toHaveLength(1);
      const file = await fileRequest(supporter, photoId);
      expect(file.status).toBe(200);
    },
    TIMEOUT,
  );
});
