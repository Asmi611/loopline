import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app.js';
import { pool } from '../../src/core/db.js';
import { events } from '../../src/core/events.js';
import { job } from '../../src/modules/resolution/jobs.js';
import { asUser, makeIncident, makeUser, resetDb } from '../factories.js';
import type { TestIncident, TestUser } from '../factories.js';

const TIMEOUT = 30_000;
const HALF_HOURS = 24;
const FULL_HOURS = 48;

const transitioned: string[] = [];
events.on('incident.transitioned', (payload) => {
  transitioned.push(payload.incidentId);
});

/** Insert a 'done' event with an old timestamp. Events are never updated. */
async function insertDoneEvent(incidentId: string, hoursAgo: number): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into incident_events
       (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, reason, created_at)
     values ($1, null, 'worker', 'Worker', 'done', 'in_progress', 'awaiting_confirmation', null,
             now() - make_interval(secs => $2))
     returning id`,
    [incidentId, hoursAgo * 3600],
  );
  const row = rows[0];
  if (!row) throw new Error('Could not insert done event');
  return row.id;
}

async function readIncident(incidentId: string) {
  const { rows } = await pool.query<{ status: string; version: number }>(
    'select status, version from incidents where id = $1',
    [incidentId],
  );
  return rows[0];
}

async function readEvents(incidentId: string) {
  const { rows } = await pool.query<{
    action: string;
    actor_id: string | null;
    actor_role: string;
    actor_label: string;
  }>(
    `select action, actor_id, actor_role, actor_label
       from incident_events
      where incident_id = $1
      order by id`,
    [incidentId],
  );
  return rows;
}

async function readNotifications(incidentId: string) {
  const { rows } = await pool.query<{
    recipient_id: string;
    idempotency_key: string;
    body: string;
  }>(
    `select recipient_id, idempotency_key, body
       from notifications
      where incident_id = $1
      order by created_at, id`,
    [incidentId],
  );
  return rows;
}

async function awaitingIncident(
  reporter: TestUser,
  doneHoursAgo: number,
): Promise<{ incident: TestIncident; doneEventId: string }> {
  const incident = await makeIncident({ created_by: reporter.id }, { status: 'awaiting_confirmation' });
  const doneEventId = await insertDoneEvent(incident.id, doneHoursAgo);
  return { incident, doneEventId };
}

describe('resolution timeout job', () => {
  beforeEach(async () => {
    await resetDb();
    transitioned.length = 0;
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it(
    'does nothing before half of CONFIRM_TIMEOUT_HOURS',
    async () => {
      const reporter = await makeUser('resident');
      const { incident } = await awaitingIncident(reporter, HALF_HOURS - 1);

      await job.run();

      expect(await readNotifications(incident.id)).toEqual([]);
      expect(await readEvents(incident.id)).toHaveLength(1); // only the inserted done event
      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation' });
      expect(transitioned).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'sends one reminder after half time and not again on a second run',
    async () => {
      const reporter = await makeUser('resident');
      const { incident, doneEventId } = await awaitingIncident(reporter, HALF_HOURS + 1);

      await job.run();
      await job.run();

      const notes = await readNotifications(incident.id);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({
        recipient_id: reporter.id,
        idempotency_key: `confirm-remind:${incident.id}:${doneEventId}`,
      });
      expect(notes[0]?.body).toMatch(/confirm/i);
      expect(notes[0]?.body).toMatch(/reopen/i);
      expect(notes[0]?.body).toMatch(/not verified/i);
      expect(await readEvents(incident.id)).toHaveLength(1);
      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation' });
      expect(transitioned).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'sends a reminder but no timeout before the full time',
    async () => {
      const reporter = await makeUser('resident');
      const { incident } = await awaitingIncident(reporter, FULL_HOURS - 1);

      await job.run();

      expect(await readNotifications(incident.id)).toHaveLength(1);
      expect(await readEvents(incident.id)).toHaveLength(1);
      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation' });
      expect(transitioned).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'times out after the full time with a system actor and emits after commit',
    async () => {
      const reporter = await makeUser('resident');
      const { incident } = await awaitingIncident(reporter, FULL_HOURS + 1);

      await job.run();

      const row = await readIncident(incident.id);
      expect(row).toMatchObject({ status: 'closed_unverified', version: incident.version + 1 });

      const rows = await readEvents(incident.id);
      expect(rows.map((r) => r.action)).toEqual(['done', 'timeout']);
      expect(rows[1]).toMatchObject({
        actor_id: null,
        actor_role: 'system',
        actor_label: 'System',
      });
      expect(transitioned).toEqual([incident.id]);
      expect(await readNotifications(incident.id)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'measures from the latest done event, not an older one',
    async () => {
      const reporter = await makeUser('resident');
      const { incident } = await awaitingIncident(reporter, FULL_HOURS + 12);
      // A newer done event restarts the clock.
      await insertDoneEvent(incident.id, 1);

      await job.run();

      expect(await readNotifications(incident.id)).toEqual([]);
      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation' });
      expect(transitioned).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'gives one reminder when two runs overlap at reminder time',
    async () => {
      const reporter = await makeUser('resident');
      const { incident, doneEventId } = await awaitingIncident(reporter, HALF_HOURS + 1);

      await Promise.all([job.run(), job.run()]);

      const notes = await readNotifications(incident.id);
      expect(notes).toHaveLength(1);
      expect(notes[0]?.idempotency_key).toBe(`confirm-remind:${incident.id}:${doneEventId}`);
      expect(await readIncident(incident.id)).toMatchObject({ status: 'awaiting_confirmation' });
      expect(transitioned).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'gives one timeout event when two runs overlap at timeout time',
    async () => {
      const reporter = await makeUser('resident');
      const { incident } = await awaitingIncident(reporter, FULL_HOURS + 1);

      await Promise.all([job.run(), job.run()]);

      expect(await readIncident(incident.id)).toMatchObject({
        status: 'closed_unverified',
        version: incident.version + 1,
      });
      const rows = await readEvents(incident.id);
      expect(rows.map((r) => r.action)).toEqual(['done', 'timeout']);
      expect(transitioned).toEqual([incident.id]);
    },
    TIMEOUT,
  );

  it(
    'confirm racing timeout ends in exactly one state and one event',
    async () => {
      const reporter = await makeUser('resident');
      const { incident } = await awaitingIncident(reporter, FULL_HOURS + 1);

      const confirmRequest = asUser(request.agent(app), reporter)
        .post(`/api/resolution/incidents/${incident.id}/confirm`)
        .send({ version: incident.version });

      const [confirmRes] = await Promise.all([confirmRequest, job.run()]);

      expect([200, 409]).toContain(confirmRes.status);
      const row = await readIncident(incident.id);
      expect(row?.version).toBe(incident.version + 1);

      const actions = (await readEvents(incident.id)).map((r) => r.action);
      if (confirmRes.status === 200) {
        expect(row?.status).toBe('verified_closed');
        expect(actions).toEqual(['done', 'confirm']);
      } else {
        // The timeout bumped the version and closed the incident.
        expect(['VERSION_CONFLICT', 'BAD_STATE']).toContain(confirmRes.body.error.code);
        expect(row?.status).toBe('closed_unverified');
        expect(actions).toEqual(['done', 'timeout']);
      }
      expect(transitioned).toEqual([incident.id]);
    },
    TIMEOUT,
  );

  it(
    'keeps going when one incident fails',
    async () => {
      const reporter = await makeUser('resident');
      const failing = await awaitingIncident(reporter, FULL_HOURS + 2);
      const healthy = await awaitingIncident(reporter, FULL_HOURS + 1);

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await pool.query('drop trigger if exists test_fail_incident_update on incidents');
      await pool.query('drop function if exists test_fail_incident_update()');
      await pool.query(
        `create function test_fail_incident_update() returns trigger language plpgsql as $$
         begin
           if new.id = '${failing.incident.id}'::uuid then
             raise exception 'test failure for incident';
           end if;
           return new;
         end $$`,
      );
      await pool.query(
        `create trigger test_fail_incident_update
           before update on incidents
           for each row execute function test_fail_incident_update()`,
      );

      try {
        await job.run();

        expect(await readIncident(failing.incident.id)).toMatchObject({
          status: 'awaiting_confirmation',
          version: failing.incident.version,
        });
        expect((await readEvents(failing.incident.id)).map((r) => r.action)).toEqual(['done']);

        expect(await readIncident(healthy.incident.id)).toMatchObject({
          status: 'closed_unverified',
          version: healthy.incident.version + 1,
        });
        expect((await readEvents(healthy.incident.id)).map((r) => r.action)).toEqual([
          'done',
          'timeout',
        ]);
        expect(transitioned).toEqual([healthy.incident.id]);
      } finally {
        await pool.query('drop trigger if exists test_fail_incident_update on incidents');
        await pool.query('drop function if exists test_fail_incident_update()');
        errorSpy.mockRestore();
      }
    },
    TIMEOUT,
  );
});
