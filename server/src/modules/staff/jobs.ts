import type { PoolClient } from 'pg';
import { pool, withTx } from '../../core/db.js';
import type { Job } from '../../core/jobs.js';
import { notify } from '../../core/notify.js';

interface LockedIncident {
  id: string;
  code: number;
  status: string;
  severity: string;
  owner_id: string | null;
  due_at: Date | null;
  review_at: Date | null;
  is_overdue: boolean;
  is_overdue_24h: boolean;
  is_review_due: boolean;
  is_severe_unacked: boolean;
}

interface UserIdRow {
  id: string;
}

async function listUsersByRole(
  client: PoolClient,
  role: 'admin' | 'warden',
): Promise<UserIdRow[]> {
  const { rows } = await client.query<UserIdRow>(
    'select id from users where role = $1 order by id',
    [role],
  );
  return rows;
}

/**
 * Notify every admin for a 24h-overdue incident and record one 'escalated'
 * event if at least one new admin notification row was actually inserted.
 * Uses INSERT ... ON CONFLICT DO NOTHING RETURNING id because core/notify.ts
 * returns void and cannot report whether a row was inserted.
 */
async function escalateToAdmins(
  client: PoolClient,
  row: LockedIncident,
  dueAtKey: string,
): Promise<void> {
  const admins = await listUsersByRole(client, 'admin');
  let createdAny = false;

  for (const admin of admins) {
    const inserted = await client.query<{ id: string }>(
      `insert into notifications (recipient_id, incident_id, body, idempotency_key)
       values ($1, $2, $3, $4)
       on conflict (idempotency_key) do nothing
       returning id`,
      [
        admin.id,
        row.id,
        `Incident #${row.code} is overdue by 24 hours or more and needs review.`,
        `escalate:${row.id}:${dueAtKey}:${admin.id}`,
      ],
    );
    if (inserted.rows.length > 0) {
      createdAny = true;
    }
  }

  if (createdAny) {
    await client.query(
      `insert into incident_events
         (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, reason)
       values ($1, null, 'system', 'System', 'escalated', $2, $2, $3)`,
      [row.id, row.status, 'Overdue by 24 hours or more'],
    );
  }
}

/**
 * Handle one incident in its own transaction. Re-evaluates all thresholds
 * against Postgres now() after locking with FOR UPDATE SKIP LOCKED.
 * Never updates incidents.
 */
async function handleIncident(incidentId: string): Promise<void> {
  await withTx(async (client: PoolClient) => {
    const locked = await client.query<LockedIncident>(
      `select id, code, status, severity, owner_id, due_at, review_at,
              (status in ('assigned', 'in_progress', 'waiting')
               and due_at is not null
               and due_at <= now()) as is_overdue,
              (status in ('assigned', 'in_progress', 'waiting')
               and due_at is not null
               and due_at <= now() - interval '24 hours') as is_overdue_24h,
              (status = 'waiting'
               and review_at is not null
               and review_at <= now()) as is_review_due,
              (status = 'open'
               and severity = 'severe'
               and created_at <= now() - interval '30 minutes') as is_severe_unacked
         from incidents
        where id = $1
        for update skip locked`,
      [incidentId],
    );
    const row = locked.rows[0];
    if (!row) return;

    if (row.is_overdue && row.due_at) {
      const dueAtKey = row.due_at.toISOString();

      if (row.owner_id) {
        await notify(client, {
          recipientId: row.owner_id,
          incidentId: row.id,
          body: `Incident #${row.code} is overdue.`,
          key: `overdue:${row.id}:${dueAtKey}`,
        });
      }

      if (row.is_overdue_24h) {
        await escalateToAdmins(client, row, dueAtKey);
      }
    }

    if (row.is_review_due && row.review_at && row.owner_id) {
      await notify(client, {
        recipientId: row.owner_id,
        incidentId: row.id,
        body: `Incident #${row.code} is waiting and its review time has passed.`,
        key: `review-due:${row.id}:${row.review_at.toISOString()}`,
      });
    }

    if (row.is_severe_unacked) {
      const wardens = await listUsersByRole(client, 'warden');
      for (const warden of wardens) {
        await notify(client, {
          recipientId: warden.id,
          incidentId: row.id,
          body: `Severe incident #${row.code} has been open for over 30 minutes without acknowledgement.`,
          key: `severe-unacked:${row.id}:${warden.id}`,
        });
      }
    }
  });
}

/**
 * Staff overdue escalation job:
 * 1. Overdue (assigned, in_progress, waiting; due_at past): notify owner once.
 * 2. 24h overdue: notify every admin once; insert one 'escalated' event only
 *    when at least one new admin notification was actually created.
 * 3. waiting with review_at past: notify owner once.
 * 4. Open severe unacknowledged for 30 minutes: notify every warden once.
 *
 * Safe to run repeatedly and concurrently. Never changes incident status.
 * One failing incident never stops the others.
 */
export async function runStaffJob(): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `select id
       from incidents
      where (status in ('assigned', 'in_progress', 'waiting')
             and due_at is not null
             and due_at <= now())
         or (status = 'waiting'
             and review_at is not null
             and review_at <= now())
         or (status = 'open'
             and severity = 'severe'
             and created_at <= now() - interval '30 minutes')
      order by created_at asc, id asc`,
  );

  for (const candidate of rows) {
    try {
      await handleIncident(candidate.id);
    } catch (err) {
      console.error(`Staff escalation job failed for incident ${candidate.id}:`, err);
    }
  }
}

export const job: Job = {
  name: 'staff',
  run: runStaffJob,
};

export default job;
