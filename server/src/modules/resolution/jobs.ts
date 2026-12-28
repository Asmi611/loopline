import type { PoolClient } from 'pg';
import { pool, withTx } from '../../core/db.js';
import { events } from '../../core/events.js';
import type { Job } from '../../core/jobs.js';
import { notify } from '../../core/notify.js';
import { applyTransition } from '../../core/stateMachine.js';

const DEFAULT_TIMEOUT_HOURS = 48;

function timeoutHours(): number {
  const raw = Number(process.env.CONFIRM_TIMEOUT_HOURS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_HOURS;
}

interface LockedIncident {
  id: string;
  code: number;
  status: string;
  created_by: string;
}

interface LatestDone {
  id: string;
  half_elapsed: boolean;
  full_elapsed: boolean;
}

interface Outcome {
  timedOut: boolean;
}

/**
 * Handle one incident in its own transaction. Returns null when the incident
 * is locked by another run, missing, no longer awaiting_confirmation, or has
 * no 'done' event.
 */
async function handleIncident(
  incidentId: string,
  halfSecs: number,
  fullSecs: number,
): Promise<Outcome | null> {
  return withTx(async (client: PoolClient) => {
    const locked = await client.query<LockedIncident>(
      `select id, code, status, created_by
         from incidents
        where id = $1
        for update skip locked`,
      [incidentId],
    );
    const row = locked.rows[0];
    if (!row || row.status !== 'awaiting_confirmation') return null;

    // Measure from the latest 'done' event, compared with the database clock.
    const done = await client.query<LatestDone>(
      `select id,
              created_at <= now() - make_interval(secs => $2) as half_elapsed,
              created_at <= now() - make_interval(secs => $3) as full_elapsed
         from incident_events
        where incident_id = $1 and action = 'done'
        order by created_at desc, id desc
        limit 1`,
      [incidentId, halfSecs, fullSecs],
    );
    const latest = done.rows[0];
    if (!latest) return null;

    if (latest.full_elapsed) {
      await applyTransition(client, {
        incidentId,
        action: 'timeout',
        actor: { id: null, role: 'system', label: 'System' },
      });
      return { timedOut: true };
    }

    if (latest.half_elapsed) {
      await notify(client, {
        recipientId: row.created_by,
        incidentId,
        body: `Incident #${row.code} is marked done. Confirm the fix or reopen it. Without an answer, it closes as not verified.`,
        key: `confirm-remind:${incidentId}:${latest.id}`,
      });
    }

    return { timedOut: false };
  });
}

/**
 * Confirm-timeout job. For each awaiting_confirmation incident:
 * - at half of CONFIRM_TIMEOUT_HOURS: remind the reporter once;
 * - at the full time: transition to closed_unverified with a system actor.
 * Safe to run twice or concurrently: one transaction per incident, row lock
 * with SKIP LOCKED, status re-check after locking. One failing incident never
 * stops the rest.
 */
export async function runResolutionJob(): Promise<void> {
  const hours = timeoutHours();
  const halfSecs = hours * 1800;
  const fullSecs = hours * 3600;

  const { rows } = await pool.query<{ id: string }>(
    `select i.id
       from incidents i
       join lateral (
         select e.created_at
           from incident_events e
          where e.incident_id = i.id and e.action = 'done'
          order by e.created_at desc, e.id desc
          limit 1
       ) d on true
      where i.status = 'awaiting_confirmation'
        and d.created_at <= now() - make_interval(secs => $1)
      order by d.created_at asc, i.id asc`,
    [halfSecs],
  );

  for (const candidate of rows) {
    try {
      const outcome = await handleIncident(candidate.id, halfSecs, fullSecs);
      if (outcome?.timedOut) {
        await events.emit('incident.transitioned', { incidentId: candidate.id });
      }
    } catch (err) {
      console.error(`Resolution job failed for incident ${candidate.id}:`, err);
    }
  }
}

export const job: Job = {
  name: 'resolution',
  run: runResolutionJob,
};

export default job;
