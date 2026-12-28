import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../src/app.js';
import { pool, withTx } from '../../src/core/db.js';
import { notify } from '../../src/core/notify.js';
import { asUser, makeIncident, makeUser, resetDb } from '../factories.js';

describe('notifications', () => {
  beforeEach(async () => {
    await resetDb();
  }, 60_000);

  afterAll(async () => {
    await pool.end();
  }, 30_000);

  it('lists latest 20 own notifications, marks own read, and blocks reading another user notification', async () => {
    const u1 = await makeUser('resident');
    const u2 = await makeUser('resident');
    const inc = await makeIncident({ created_by: u1.id });

    await withTx(async (client) => {
      for (let i = 0; i < 22; i++) {
        await notify(client, {
          recipientId: u1.id,
          incidentId: inc.id,
          body: `Notification ${i}`,
          key: `n-u1-${i}`,
        });
      }
      await notify(client, {
        recipientId: u2.id,
        incidentId: inc.id,
        body: 'Secret for u2',
        key: 'n-u2-1',
      });
    });

    const list1 = await asUser(request(app).get('/api/notifications'), u1);
    expect(list1.status).toBe(200);
    expect(list1.body.notifications).toHaveLength(20);
    expect(list1.body.unreadCount).toBe(22);

    const list2 = await asUser(request(app).get('/api/notifications'), u2);
    expect(list2.status).toBe(200);
    expect(list2.body.notifications).toHaveLength(1);
    const u2NoteId = list2.body.notifications[0].id as string;

    // u1 cannot mark u2's notification as read
    const crossRead = await asUser(request(app).post(`/api/notifications/${u2NoteId}/read`), u1);
    expect(crossRead.status).toBe(404);

    // u2's notification is still unread
    const dbCheck = await pool.query('select read_at from notifications where id = $1', [u2NoteId]);
    expect(dbCheck.rows[0]?.read_at).toBeNull();

    // u2 can mark own notification as read
    const ownRead = await asUser(request(app).post(`/api/notifications/${u2NoteId}/read`), u2);
    expect(ownRead.status).toBe(200);
    expect(ownRead.body.readAt).toBeTruthy();
  });
});
