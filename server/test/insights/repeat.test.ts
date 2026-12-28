import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { asUser, makeIncident, makeLocation, makeUser, resetDb } from '../factories.js';

describe('insights repeat history', () => {
  beforeEach(async () => {
    await resetDb();
  }, 60_000);

  afterAll(async () => {
    await pool.end();
  }, 30_000);

  it('computes exact 90-day counts, median ack hours, and hides recent list from residents', async () => {
    const loc = await makeLocation({ block: 'Block B', floor: '1' });
    const otherLoc = await makeLocation({ block: 'Block A', floor: '1' });
    const resident = await makeUser('resident');
    const warden = await makeUser('warden');

    const now = Date.now();
    const d1 = new Date(now - 20 * 24 * 60 * 60_000);
    const d2 = new Date(now - 10 * 24 * 60 * 60_000);
    const d3 = new Date(now - 2 * 24 * 60 * 60_000);
    const oldDate = new Date(now - 100 * 24 * 60 * 60_000); // outside 90 days

    const i1 = await makeIncident({ category: 'plumbing', location_id: loc.id }, { status: 'verified_closed' });
    const i2 = await makeIncident({ category: 'plumbing', location_id: loc.id }, { status: 'closed_unverified' });
    const i3 = await makeIncident({ category: 'plumbing', location_id: loc.id }, { status: 'reopened' });
    const i4 = await makeIncident({ category: 'plumbing', location_id: loc.id }, { status: 'open' });
    // Excluded: outside 90d, different category, different location
    const iOld = await makeIncident({ category: 'plumbing', location_id: loc.id }, { status: 'verified_closed' });
    await makeIncident({ category: 'electrical', location_id: loc.id }, { status: 'open' });
    await makeIncident({ category: 'plumbing', location_id: otherLoc.id }, { status: 'open' });

    await pool.query('update incidents set created_at = $2 where id = $1', [i1.id, d1]);
    await pool.query('update incidents set created_at = $2 where id = $1', [i2.id, d2]);
    await pool.query('update incidents set created_at = $2 where id = $1', [i3.id, d3]);
    await pool.query('update incidents set created_at = $2 where id = $1', [iOld.id, oldDate]);

    // Hand-built ack events: 2h, 4h, 10h -> median = 4h
    await pool.query(
      `insert into incident_events (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, created_at)
       values
         ($1, $4, 'warden', 'Warden', 'acknowledge', 'open', 'acknowledged', $5),
         ($2, $4, 'warden', 'Warden', 'acknowledge', 'open', 'acknowledged', $6),
         ($3, $4, 'warden', 'Warden', 'acknowledge', 'open', 'acknowledged', $7)`,
      [
        i1.id,
        i2.id,
        i3.id,
        warden.id,
        new Date(d1.getTime() + 2 * 60 * 60_000),
        new Date(d2.getTime() + 4 * 60 * 60_000),
        new Date(d3.getTime() + 10 * 60 * 60_000),
      ],
    );

    const resResident = await asUser(
      request(app).get(`/api/insights/repeat?category=plumbing&locationId=${loc.id}`),
      resident,
    );
    expect(resResident.status).toBe(200);
    expect(resResident.body.count).toBe(4);
    expect(resResident.body.medianAckHours).toBe(4);
    expect(resResident.body.counts).toEqual({
      verified: 1,
      unverified: 1,
      open: 1,
      reopened: 1,
    });
    expect(resResident.body.recent).toBeUndefined();

    const resWarden = await asUser(
      request(app).get(`/api/insights/repeat?category=plumbing&locationId=${loc.id}`),
      warden,
    );
    expect(resWarden.status).toBe(200);
    expect(resWarden.body.recent).toHaveLength(4);
  }, 30_000);
});
