import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { evaluate } from '../../src/modules/insights/service.js';
import { asUser, makeIncident, makeMess, makeUser, resetDb } from '../factories.js';

describe('insights alerts (cluster & severe)', () => {
  beforeEach(async () => {
    await resetDb();
  }, 60_000);

  afterAll(async () => {
    await pool.end();
  }, 30_000);

  it('2 distinct residents create no cluster alert; 3rd creates 1 alert and notifies wardens once', async () => {
    const mess = await makeMess('North Mess');
    const warden = await makeUser('warden');
    const r1 = await makeUser('resident');
    const r2 = await makeUser('resident');
    const r3 = await makeUser('resident');

    const now = new Date();
    const i1 = await makeIncident({
      category: 'food',
      mess_id: mess.id,
      meal: 'lunch',
      created_by: r1.id,
      occurred_at: now.toISOString(),
    });
    const i2 = await makeIncident({
      category: 'food',
      mess_id: mess.id,
      meal: 'lunch',
      created_by: r2.id,
      occurred_at: new Date(now.getTime() + 30 * 60_000).toISOString(),
    });

    await evaluate(i1.id);
    await evaluate(i2.id);
    expect((await pool.query('select id from safety_alerts')).rowCount).toBe(0);

    const i3 = await makeIncident({
      category: 'food',
      mess_id: mess.id,
      meal: 'lunch',
      created_by: r3.id,
      occurred_at: new Date(now.getTime() + 60 * 60_000).toISOString(),
    });
    await evaluate(i3.id);

    const alerts = await pool.query('select * from safety_alerts');
    expect(alerts.rowCount).toBe(1);
    expect(alerts.rows[0]?.kind).toBe('cluster');
    expect(alerts.rows[0]?.distinct_reporter_count).toBe(3);

    const links = await pool.query('select incident_id from alert_incidents where alert_id = $1', [
      alerts.rows[0]?.id,
    ]);
    expect(links.rowCount).toBe(3);

    const notes = await pool.query('select * from notifications where recipient_id = $1', [warden.id]);
    expect(notes.rowCount).toBe(1);
  });

  it('same resident 3 times does not trigger a cluster alert', async () => {
    const mess = await makeMess('North Mess');
    const r1 = await makeUser('resident');

    for (let k = 0; k < 3; k++) {
      const inc = await makeIncident({
        category: 'food',
        mess_id: mess.id,
        meal: 'lunch',
        created_by: r1.id,
      });
      await evaluate(inc.id);
    }

    expect((await pool.query('select id from safety_alerts')).rowCount).toBe(0);
  });

  it('supporters count toward distinct residents in the cluster', async () => {
    const mess = await makeMess('South Mess');
    const r1 = await makeUser('resident');
    const r2 = await makeUser('resident');
    const r3 = await makeUser('resident');

    const inc = await makeIncident({
      category: 'food',
      mess_id: mess.id,
      meal: 'dinner',
      created_by: r1.id,
    });
    await pool.query('insert into incident_supporters (incident_id, user_id) values ($1, $2), ($1, $3)', [
      inc.id,
      r2.id,
      r3.id,
    ]);

    await evaluate(inc.id);

    const alerts = await pool.query('select * from safety_alerts');
    expect(alerts.rowCount).toBe(1);
    expect(alerts.rows[0]?.distinct_reporter_count).toBe(3);
  });

  it('different meal or different mess does not cluster', async () => {
    const m1 = await makeMess('North Mess');
    const m2 = await makeMess('South Mess');
    const r1 = await makeUser('resident');
    const r2 = await makeUser('resident');
    const r3 = await makeUser('resident');

    const i1 = await makeIncident({ category: 'food', mess_id: m1.id, meal: 'lunch', created_by: r1.id });
    const i2 = await makeIncident({ category: 'food', mess_id: m1.id, meal: 'dinner', created_by: r2.id });
    const i3 = await makeIncident({ category: 'food', mess_id: m2.id, meal: 'lunch', created_by: r3.id });

    await evaluate(i1.id);
    await evaluate(i2.id);
    await evaluate(i3.id);

    expect((await pool.query('select id from safety_alerts')).rowCount).toBe(0);
  });

  it('outside 3-hour window does not cluster', async () => {
    const mess = await makeMess('North Mess');
    const r1 = await makeUser('resident');
    const r2 = await makeUser('resident');
    const r3 = await makeUser('resident');

    // Use fixed IST midday timestamps today so all 3 fall on the same IST date but >3h apart
    const base = new Date();
    base.setUTCHours(2, 0, 0, 0); // 07:30 IST
    const i1 = await makeIncident({
      category: 'food',
      mess_id: mess.id,
      meal: 'lunch',
      created_by: r1.id,
      occurred_at: base.toISOString(),
    });
    const i2 = await makeIncident({
      category: 'food',
      mess_id: mess.id,
      meal: 'lunch',
      created_by: r2.id,
      occurred_at: new Date(base.getTime() + 4 * 60 * 60_000).toISOString(),
    });
    const i3 = await makeIncident({
      category: 'food',
      mess_id: mess.id,
      meal: 'lunch',
      created_by: r3.id,
      occurred_at: new Date(base.getTime() + 8 * 60 * 60_000).toISOString(),
    });

    await evaluate(i1.id);
    await evaluate(i2.id);
    await evaluate(i3.id);

    expect((await pool.query('select id from safety_alerts')).rowCount).toBe(0);
  });

  it('5 parallel evaluations produce exactly 1 cluster alert', async () => {
    const mess = await makeMess('North Mess');
    const ids: string[] = [];
    for (let k = 0; k < 5; k++) {
      const r = await makeUser('resident');
      const inc = await makeIncident({
        category: 'food',
        mess_id: mess.id,
        meal: 'lunch',
        created_by: r.id,
      });
      ids.push(inc.id);
    }

    await Promise.all(ids.map((id) => evaluate(id)));

    const alerts = await pool.query("select * from safety_alerts where kind = 'cluster'");
    expect(alerts.rowCount).toBe(1);
    expect(alerts.rows[0]?.distinct_reporter_count).toBe(5);
  }, 60_000);

  it('severe food/safety incident creates exactly one severe alert', async () => {
    const warden = await makeUser('warden');
    const inc = await makeIncident({ category: 'safety', severity: 'severe' });

    await evaluate(inc.id);
    await evaluate(inc.id);

    const alerts = await pool.query("select * from safety_alerts where kind = 'severe'");
    expect(alerts.rowCount).toBe(1);

    const notes = await pool.query('select * from notifications where recipient_id = $1', [warden.id]);
    expect(notes.rowCount).toBe(1);
  });

  it('ack and resolve enforce warden/admin roles and require outcome on resolve', async () => {
    const resident = await makeUser('resident');
    const warden = await makeUser('warden');
    const inc = await makeIncident({ category: 'safety', severity: 'severe' });
    await evaluate(inc.id);

    const resDenied = await asUser(request(app).get('/api/insights/alerts'), resident);
    expect(resDenied.status).toBe(403);

    const listRes = await asUser(request(app).get('/api/insights/alerts'), warden);
    expect(listRes.status).toBe(200);
    expect(listRes.body.alerts).toHaveLength(1);
    const alertId = listRes.body.alerts[0].id as string;

    const ackDenied = await asUser(request(app).post(`/api/insights/alerts/${alertId}/ack`), resident);
    expect(ackDenied.status).toBe(403);

    const ackOk = await asUser(request(app).post(`/api/insights/alerts/${alertId}/ack`), warden);
    expect(ackOk.status).toBe(200);
    expect(ackOk.body.status).toBe('acknowledged');

    const resolveMissing = await asUser(
      request(app).post(`/api/insights/alerts/${alertId}/resolve`),
      warden,
    ).send({ outcome: '   ' });
    expect(resolveMissing.status).toBe(422);

    const resolveOk = await asUser(
      request(app).post(`/api/insights/alerts/${alertId}/resolve`),
      warden,
    ).send({ outcome: 'Inspected kitchen batch and spoke with mess supervisor.' });
    expect(resolveOk.status).toBe(200);
    expect(resolveOk.body.status).toBe('resolved');
  });
});
