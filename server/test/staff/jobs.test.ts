import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Status } from '../../../shared/contract.js';
import { pool } from '../../src/core/db.js';
import { job } from '../../src/modules/staff/jobs.js';
import { makeIncident, makeUser, resetDb } from '../factories.js';

const TIMEOUT = 30_000;

async function setCreatedAt(incidentId: string, minutesAgo: number): Promise<void> {
  await pool.query(
    `update incidents set created_at = now() - make_interval(mins => $2) where id = $1`,
    [incidentId, minutesAgo],
  );
}

function isoOffsetMs(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

async function readIncident(incidentId: string) {
  const { rows } = await pool.query<{ status: string; version: number; due_at: Date | null }>(
    'select status, version, due_at from incidents where id = $1',
    [incidentId],
  );
  return rows[0];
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
      order by idempotency_key asc`,
    [incidentId],
  );
  return rows;
}

async function readEvents(incidentId: string) {
  const { rows } = await pool.query<{
    action: string;
    old_state: string | null;
    new_state: string | null;
    actor_id: string | null;
    actor_role: string;
    actor_label: string;
    reason: string | null;
  }>(
    `select action, old_state, new_state, actor_id, actor_role, actor_label, reason
       from incident_events
      where incident_id = $1
      order by id asc`,
    [incidentId],
  );
  return rows;
}

describe('staff overdue escalation job', () => {
  beforeEach(async () => {
    await resetDb();
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('overdue owner reminders', () => {
    it(
      'does nothing before due_at and notifies the owner once after due_at for eligible statuses',
      async () => {
        const owner = await makeUser('warden');
        const futureDue = isoOffsetMs(5 * 60 * 1000);
        const pastDue = isoOffsetMs(-5 * 60 * 1000);

        const notDue = await makeIncident({ owner_id: owner.id, due_at: futureDue }, { status: 'assigned' });
        const assigned = await makeIncident({ owner_id: owner.id, due_at: pastDue }, { status: 'assigned' });
        const inProgress = await makeIncident({ owner_id: owner.id, due_at: pastDue }, { status: 'in_progress' });
        const waiting = await makeIncident({ owner_id: owner.id, due_at: pastDue }, { status: 'waiting' });

        await job.run();

        expect(await readNotifications(notDue.id)).toEqual([]);

        for (const inc of [assigned, inProgress, waiting]) {
          const saved = await readIncident(inc.id);
          expect(saved).toMatchObject({ status: inc.status, version: inc.version });
          const expectedDue = saved!.due_at!.toISOString();
          expect(await readNotifications(inc.id)).toEqual([
            expect.objectContaining({
              recipient_id: owner.id,
              idempotency_key: `overdue:${inc.id}:${expectedDue}`,
            }),
          ]);
          expect(await readEvents(inc.id)).toEqual([]);
        }
      },
      TIMEOUT,
    );

    it(
      'ignores ineligible statuses and does not fail when owner_id is null',
      async () => {
        const owner = await makeUser('warden');
        const pastDue = isoOffsetMs(-10 * 60 * 1000);
        const ineligible: Status[] = [
          'open',
          'acknowledged',
          'reopened',
          'awaiting_confirmation',
          'verified_closed',
          'closed_unverified',
        ];

        const skipped = await Promise.all(
          ineligible.map((status) => makeIncident({ owner_id: owner.id, due_at: pastDue }, { status })),
        );
        const orphan = await makeIncident({ owner_id: null, due_at: pastDue }, { status: 'assigned' });

        await job.run();

        for (const inc of skipped) {
          expect(await readNotifications(inc.id)).toEqual([]);
          expect(await readEvents(inc.id)).toEqual([]);
        }
        expect(await readNotifications(orphan.id)).toEqual([]);
        expect(await readEvents(orphan.id)).toEqual([]);
      },
      TIMEOUT,
    );
  });

  describe('24h overdue admin escalation', () => {
    it(
      'does not escalate to admins before 24 hours overdue',
      async () => {
        const owner = await makeUser('warden');
        await makeUser('admin');
        const dueAlmost24h = isoOffsetMs(-(23 * 60 + 55) * 60 * 1000);

        const incident = await makeIncident({ owner_id: owner.id, due_at: dueAlmost24h }, { status: 'assigned' });

        await job.run();

        const notes = await readNotifications(incident.id);
        expect(notes).toHaveLength(1);
        expect(notes[0]?.recipient_id).toBe(owner.id);
        expect(notes[0]?.idempotency_key).toMatch(/^overdue:/);
        expect(await readEvents(incident.id)).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      'notifies every admin and records one escalated event without changing status',
      async () => {
        const owner = await makeUser('warden');
        const admin1 = await makeUser('admin', { name: 'Admin One' });
        const admin2 = await makeUser('admin', { name: 'Admin Two' });
        const due25hAgo = isoOffsetMs(-25 * 60 * 60 * 1000);

        const incident = await makeIncident({ owner_id: owner.id, due_at: due25hAgo }, { status: 'in_progress' });

        await job.run();

        const saved = await readIncident(incident.id);
        expect(saved).toMatchObject({ status: 'in_progress', version: incident.version });
        const dueKey = saved!.due_at!.toISOString();

        const notes = await readNotifications(incident.id);
        const expectedKeys = [
          `overdue:${incident.id}:${dueKey}`,
          `escalate:${incident.id}:${dueKey}:${admin1.id}`,
          `escalate:${incident.id}:${dueKey}:${admin2.id}`,
        ].sort();
        expect(notes.map((n) => n.idempotency_key).sort()).toEqual(expectedKeys);

        expect(await readEvents(incident.id)).toEqual([
          {
            action: 'escalated',
            old_state: 'in_progress',
            new_state: 'in_progress',
            actor_id: null,
            actor_role: 'system',
            actor_label: 'System',
            reason: 'Overdue by 24 hours or more',
          },
        ]);
      },
      TIMEOUT,
    );

    it(
      'inserts no escalated event when there are no admins, and inserts one when a new admin is added later',
      async () => {
        const owner = await makeUser('warden');
        const due25hAgo = isoOffsetMs(-25 * 60 * 60 * 1000);
        const incident = await makeIncident({ owner_id: owner.id, due_at: due25hAgo }, { status: 'assigned' });

        await job.run();

        expect(await readEvents(incident.id)).toEqual([]);
        expect(await readNotifications(incident.id)).toHaveLength(1); // owner overdue only

        const admin1 = await makeUser('admin');
        await job.run();

        expect(await readEvents(incident.id)).toHaveLength(1);
        expect(
          (await readNotifications(incident.id)).filter((n) => n.recipient_id === admin1.id),
        ).toHaveLength(1);

        // No new admin notifications on repeat run -> no new event.
        await job.run();
        expect(await readEvents(incident.id)).toHaveLength(1);

        // Adding another admin triggers one new notification and one new event.
        const admin2 = await makeUser('admin');
        await job.run();
        expect(await readEvents(incident.id)).toHaveLength(2);
        expect(
          (await readNotifications(incident.id)).filter((n) => n.recipient_id === admin2.id),
        ).toHaveLength(1);
      },
      TIMEOUT,
    );

    it(
      'escalates orphaned 24h-overdue incidents even when owner_id is null',
      async () => {
        const admin = await makeUser('admin');
        const due25hAgo = isoOffsetMs(-25 * 60 * 60 * 1000);
        const incident = await makeIncident({ owner_id: null, due_at: due25hAgo }, { status: 'waiting' });

        await job.run();

        const saved = await readIncident(incident.id);
        const dueKey = saved!.due_at!.toISOString();
        expect(await readNotifications(incident.id)).toEqual([
          expect.objectContaining({
            recipient_id: admin.id,
            idempotency_key: `escalate:${incident.id}:${dueKey}:${admin.id}`,
          }),
        ]);
        expect(await readEvents(incident.id)).toHaveLength(1);
      },
      TIMEOUT,
    );
  });

  describe('waiting review_at reminders', () => {
    it(
      'notifies owner once only when waiting and review_at is past',
      async () => {
        const owner = await makeUser('warden');
        const futureReview = isoOffsetMs(10 * 60 * 1000);
        const pastReview = isoOffsetMs(-10 * 60 * 1000);
        const futureDue = isoOffsetMs(24 * 60 * 60 * 1000);

        const waitingFuture = await makeIncident(
          { owner_id: owner.id, due_at: futureDue, review_at: futureReview },
          { status: 'waiting' },
        );
        const waitingPast = await makeIncident(
          { owner_id: owner.id, due_at: futureDue, review_at: pastReview },
          { status: 'waiting' },
        );
        const inProgressPast = await makeIncident(
          { owner_id: owner.id, due_at: futureDue, review_at: pastReview },
          { status: 'in_progress' },
        );

        await job.run();

        expect(await readNotifications(waitingFuture.id)).toEqual([]);
        expect(await readNotifications(inProgressPast.id)).toEqual([]);

        const reviewKey = new Date(pastReview).toISOString();
        expect(await readNotifications(waitingPast.id)).toEqual([
          expect.objectContaining({
            recipient_id: owner.id,
            idempotency_key: `review-due:${waitingPast.id}:${reviewKey}`,
          }),
        ]);
        expect(await readIncident(waitingPast.id)).toMatchObject({
          status: 'waiting',
          version: waitingPast.version,
        });
        expect(await readEvents(waitingPast.id)).toEqual([]);
      },
      TIMEOUT,
    );
  });

  describe('open severe unacknowledged for 30 minutes', () => {
    it(
      'notifies every warden once after 30 minutes and ignores younger, non-severe, or acknowledged incidents',
      async () => {
        const warden1 = await makeUser('warden', { name: 'Warden One' });
        const warden2 = await makeUser('warden', { name: 'Warden Two' });

        const severeYoung = await makeIncident({ severity: 'severe' }, { status: 'open' });
        const severeOld = await makeIncident({ severity: 'severe' }, { status: 'open' });
        const highOld = await makeIncident({ severity: 'high' }, { status: 'open' });
        const severeAcked = await makeIncident({ severity: 'severe' }, { status: 'acknowledged' });

        await setCreatedAt(severeYoung.id, 29);
        await setCreatedAt(severeOld.id, 31);
        await setCreatedAt(highOld.id, 31);
        await setCreatedAt(severeAcked.id, 31);

        await job.run();

        expect(await readNotifications(severeYoung.id)).toEqual([]);
        expect(await readNotifications(highOld.id)).toEqual([]);
        expect(await readNotifications(severeAcked.id)).toEqual([]);

        const notes = await readNotifications(severeOld.id);
        expect(notes.map((n) => n.idempotency_key).sort()).toEqual(
          [
            `severe-unacked:${severeOld.id}:${warden1.id}`,
            `severe-unacked:${severeOld.id}:${warden2.id}`,
          ].sort(),
        );
        expect(await readIncident(severeOld.id)).toMatchObject({
          status: 'open',
          version: severeOld.version,
        });
        expect(await readEvents(severeOld.id)).toEqual([]);
      },
      TIMEOUT,
    );
  });

  describe('idempotency, concurrency and fault isolation', () => {
    it(
      'creates no duplicate notifications or events when run twice sequentially',
      async () => {
        const owner = await makeUser('warden');
        await makeUser('admin');
        const due25hAgo = isoOffsetMs(-25 * 60 * 60 * 1000);
        const pastReview = isoOffsetMs(-15 * 60 * 1000);

        const overdue = await makeIncident(
          { owner_id: owner.id, due_at: due25hAgo, review_at: pastReview },
          { status: 'waiting' },
        );
        const severe = await makeIncident({ severity: 'severe' }, { status: 'open' });
        await setCreatedAt(severe.id, 35);

        await job.run();
        const firstOverdueNotes = await readNotifications(overdue.id);
        const firstOverdueEvents = await readEvents(overdue.id);
        const firstSevereNotes = await readNotifications(severe.id);

        await job.run();
        expect(await readNotifications(overdue.id)).toEqual(firstOverdueNotes);
        expect(await readEvents(overdue.id)).toEqual(firstOverdueEvents);
        expect(await readNotifications(severe.id)).toEqual(firstSevereNotes);
        expect(firstOverdueNotes).toHaveLength(3); // owner overdue + owner review + admin escalate
        expect(firstOverdueEvents).toHaveLength(1);
        expect(firstSevereNotes).toHaveLength(1);
      },
      TIMEOUT,
    );

    it(
      'creates no duplicate notifications or events when run concurrently',
      async () => {
        const owner = await makeUser('warden');
        await makeUser('admin');
        const due25hAgo = isoOffsetMs(-25 * 60 * 60 * 1000);
        const pastReview = isoOffsetMs(-15 * 60 * 1000);

        const overdue = await makeIncident(
          { owner_id: owner.id, due_at: due25hAgo, review_at: pastReview },
          { status: 'waiting' },
        );
        const severe = await makeIncident({ severity: 'severe' }, { status: 'open' });
        await setCreatedAt(severe.id, 35);

        await Promise.all([job.run(), job.run(), job.run()]);

        expect(await readNotifications(overdue.id)).toHaveLength(3);
        expect(await readEvents(overdue.id)).toHaveLength(1);
        expect(await readNotifications(severe.id)).toHaveLength(1);
        expect(await readIncident(overdue.id)).toMatchObject({
          status: 'waiting',
          version: overdue.version,
        });
      },
      TIMEOUT,
    );

    it(
      'continues processing healthy incidents when one incident fails',
      async () => {
        const owner = await makeUser('warden');
        const admin = await makeUser('admin');
        const due25hAgo = isoOffsetMs(-25 * 60 * 60 * 1000);

        const failing = await makeIncident({ owner_id: owner.id, due_at: due25hAgo }, { status: 'assigned' });
        const healthy = await makeIncident({ owner_id: owner.id, due_at: due25hAgo }, { status: 'assigned' });

        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        await pool.query('drop trigger if exists test_fail_staff_notify on notifications');
        await pool.query('drop function if exists test_fail_staff_notify()');
        await pool.query(
          `create function test_fail_staff_notify() returns trigger language plpgsql as $$
           begin
             if new.incident_id = '${failing.id}'::uuid then
               raise exception 'test notification failure';
             end if;
             return new;
           end $$`,
        );
        await pool.query(
          `create trigger test_fail_staff_notify
             before insert on notifications
             for each row execute function test_fail_staff_notify()`,
        );

        try {
          await job.run();

          expect(await readNotifications(failing.id)).toEqual([]);
          expect(await readEvents(failing.id)).toEqual([]);

          const healthyNotes = await readNotifications(healthy.id);
          expect(healthyNotes).toHaveLength(2);
          expect(healthyNotes.map((n) => n.recipient_id).sort()).toEqual(
            [owner.id, admin.id].sort(),
          );
          expect(await readEvents(healthy.id)).toHaveLength(1);
        } finally {
          await pool.query('drop trigger if exists test_fail_staff_notify on notifications');
          await pool.query('drop function if exists test_fail_staff_notify()');
          errorSpy.mockRestore();
        }
      },
      TIMEOUT,
    );
  });
});
