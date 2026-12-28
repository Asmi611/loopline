import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { asUser, makeIncident, makeLocation, makeUser, resetDb } from '../factories.js';

describe('insights dashboard', () => {
  beforeEach(async () => {
    await resetDb();
  }, 60_000);

  afterAll(async () => {
    await pool.end();
  }, 30_000);

  it('denies residents and returns null (no data yet) on an empty database', async () => {
    const resident = await makeUser('resident');
    const warden = await makeUser('warden');

    const denied = await asUser(request(app).get('/api/insights/dashboard'), resident);
    expect(denied.status).toBe(403);

    const empty = await asUser(request(app).get('/api/insights/dashboard'), warden);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({
      medianAckHours: null,
      medianAssignHours: null,
      verifiedResolutionRate: null,
      verifiedCount: 0,
      unverifiedCount: 0,
      awaitingCount: 0,
      reopenRate: null,
      repeatRate: null,
      alertReviewLatencyHours: null,
      openByCategory: [],
      openByBlock: [],
    });
  });

  it('computes exact dashboard formulas from incidents, events, and alerts', async () => {
    const warden = await makeUser('warden');
    const locB = await makeLocation({ block: 'Block B', floor: '1' });
    const locA = await makeLocation({ block: 'Block A', floor: '2' });

    const t0 = new Date(Date.now() - 24 * 60 * 60_000);

    // 4 incidents total:
    // i1: verified_closed, Block B plumbing (repeat group), reopen_count = 1
    // i2: closed_unverified, Block B plumbing (repeat group)
    // i3: awaiting_confirmation, Block A electrical
    // i4: open, Block A electrical
    // Verified resolution rate = 1 / (1 + 1 + 1) = 33.3%
    // Reopen rate = 1 / 4 = 25%
    // Repeat rate = 2 / 4 = 50% (only Block B plumbing has >= 2; wait Block A electrical also has 2 -> 4/4 = 100%, so make i4 internet!)
    const i1 = await makeIncident(
      { category: 'plumbing', location_id: locB.id, reopen_count: 1 },
      { status: 'verified_closed' },
    );
    const i2 = await makeIncident(
      { category: 'plumbing', location_id: locB.id },
      { status: 'closed_unverified' },
    );
    const i3 = await makeIncident(
      { category: 'electrical', location_id: locA.id },
      { status: 'awaiting_confirmation' },
    );
    const i4 = await makeIncident(
      { category: 'internet', location_id: locA.id },
      { status: 'open' },
    );

    await pool.query('update incidents set created_at = $2 where id = any($1::uuid[])', [
      [i1.id, i2.id, i3.id, i4.id],
      t0,
    ]);

    // Ack events at +2h and +6h -> median = 4h
    // Assign events at +3h and +9h -> median = 6h
    await pool.query(
      `insert into incident_events (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, created_at)
       values
         ($1, $3, 'warden', 'Warden', 'acknowledge', 'open', 'acknowledged', $4),
         ($2, $3, 'warden', 'Warden', 'acknowledge', 'open', 'acknowledged', $5),
         ($1, $3, 'warden', 'Warden', 'assign', 'acknowledged', 'assigned', $6),
         ($2, $3, 'warden', 'Warden', 'assign', 'acknowledged', 'assigned', $7)`,
      [
        i1.id,
        i2.id,
        warden.id,
        new Date(t0.getTime() + 2 * 60 * 60_000),
        new Date(t0.getTime() + 6 * 60 * 60_000),
        new Date(t0.getTime() + 3 * 60 * 60_000),
        new Date(t0.getTime() + 9 * 60 * 60_000),
      ],
    );

    // Alert acknowledged after 1.5h
    await pool.query(
      `insert into safety_alerts (kind, status, acknowledged_by, created_at, acknowledged_at)
       values ('severe', 'acknowledged', $1, $2, $3)`,
      [warden.id, t0, new Date(t0.getTime() + 1.5 * 60 * 60_000)],
    );

    const res = await asUser(request(app).get('/api/insights/dashboard'), warden);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      medianAckHours: 4,
      medianAssignHours: 6,
      verifiedResolutionRate: 33.3,
      verifiedCount: 1,
      unverifiedCount: 1,
      awaitingCount: 1,
      reopenRate: 25,
      repeatRate: 50,
      alertReviewLatencyHours: 1.5,
      openByCategory: [
        { category: 'electrical', count: 1 },
        { category: 'internet', count: 1 },
      ],
      openByBlock: [{ block: 'Block A', count: 2 }],
    });
  }, 30_000);
});
