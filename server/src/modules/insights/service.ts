import type { PoolClient } from 'pg';
import { pool, withTx } from '../../core/db.js';
import { AppError } from '../../core/errors.js';
import { events } from '../../core/events.js';
import { notify } from '../../core/notify.js';

function clusterMin(): number {
  const n = Number(process.env.CLUSTER_MIN ?? 3);
  return Number.isFinite(n) && n >= 1 ? n : 3;
}

function clusterWindowHours(): number {
  const n = Number(process.env.CLUSTER_WINDOW_HOURS ?? 3);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

interface IncidentEvalRow {
  id: string;
  category: string;
  severity: string;
  mess_id: string | null;
  meal: string | null;
  occurred_at: Date;
  created_by: string;
  ist_date: string;
}

interface CandidateIncident {
  id: string;
  created_by: string;
  occurred_at: Date;
  supporters: string[];
}

async function notifyWardens(
  client: PoolClient,
  alertId: string,
  incidentId: string | null,
  body: string,
): Promise<void> {
  const { rows: wardens } = await client.query<{ id: string }>(
    "select id from users where role = 'warden'",
  );
  for (const warden of wardens) {
    await notify(client, {
      recipientId: warden.id,
      incidentId,
      body,
      key: `alert:${alertId}:${warden.id}`,
    });
  }
}

async function evaluateSevere(client: PoolClient, inc: IncidentEvalRow): Promise<void> {
  if (inc.severity !== 'severe') return;
  if (inc.category !== 'food' && inc.category !== 'safety') return;

  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`severe:${inc.id}`]);

  const existing = await client.query<{ id: string }>(
    `select sa.id
     from safety_alerts sa
     join alert_incidents ai on ai.alert_id = sa.id
     where ai.incident_id = $1 and sa.kind = 'severe'
     limit 1`,
    [inc.id],
  );
  if (existing.rowCount && existing.rowCount > 0) return;

  const { rows } = await client.query<{ id: string }>(
    `insert into safety_alerts
       (kind, mess_id, meal, service_date, window_start, window_end, distinct_reporter_count, status)
     values ('severe', $1, $2, $3::date, $4, $4, 1, 'open')
     returning id`,
    [inc.mess_id, inc.meal, inc.ist_date, inc.occurred_at],
  );
  const alertId = rows[0]?.id;
  if (!alertId) return;

  await client.query(
    'insert into alert_incidents (alert_id, incident_id) values ($1, $2) on conflict do nothing',
    [alertId, inc.id],
  );

  await notifyWardens(
    client,
    alertId,
    inc.id,
    `Severe ${inc.category} report received — immediate review requested.`,
  );
}

async function evaluateCluster(client: PoolClient, inc: IncidentEvalRow): Promise<void> {
  if (inc.category !== 'food' || !inc.mess_id || !inc.meal) return;

  const lockKey = `${inc.mess_id}:${inc.meal}:${inc.ist_date}`;
  await client.query('select pg_advisory_xact_lock(hashtext($1))', [lockKey]);

  const { rows: candidates } = await client.query<{
    id: string;
    created_by: string;
    occurred_at: Date;
    supporters: string[] | null;
  }>(
    `select i.id, i.created_by, i.occurred_at,
            coalesce(array_agg(s.user_id) filter (where s.user_id is not null), '{}') as supporters
     from incidents i
     left join incident_supporters s on s.incident_id = i.id
     where i.category = 'food'
       and i.mess_id = $1
       and i.meal = $2
       and (i.occurred_at at time zone 'Asia/Kolkata')::date = $3::date
     group by i.id
     order by i.occurred_at asc`,
    [inc.mess_id, inc.meal, inc.ist_date],
  );

  const items: CandidateIncident[] = candidates.map((r) => ({
    id: r.id,
    created_by: r.created_by,
    occurred_at: new Date(r.occurred_at),
    supporters: r.supporters ?? [],
  }));

  const windowMs = clusterWindowHours() * 60 * 60 * 1000;
  const minCount = clusterMin();

  let bestWindow: {
    start: Date;
    end: Date;
    residents: Set<string>;
    incidentIds: string[];
  } | null = null;

  for (let i = 0; i < items.length; i++) {
    const startItem = items[i];
    if (!startItem) continue;
    const start = startItem.occurred_at;
    const cutoff = start.getTime() + windowMs;

    const residents = new Set<string>();
    const incidentIds: string[] = [];
    let end = start;

    for (let j = i; j < items.length; j++) {
      const item = items[j];
      if (!item) continue;
      if (item.occurred_at.getTime() > cutoff) break;
      incidentIds.push(item.id);
      residents.add(item.created_by);
      for (const sup of item.supporters) {
        residents.add(sup);
      }
      if (item.occurred_at > end) end = item.occurred_at;
    }

    if (
      !bestWindow ||
      residents.size > bestWindow.residents.size ||
      (residents.size === bestWindow.residents.size && incidentIds.includes(inc.id))
    ) {
      bestWindow = { start, end, residents, incidentIds };
    }
  }

  if (!bestWindow || bestWindow.residents.size < minCount) return;

  const existing = await client.query<{ id: string }>(
    `select id from safety_alerts
     where kind = 'cluster'
       and mess_id = $1
       and meal = $2
       and service_date = $3::date
       and status <> 'resolved'
     limit 1`,
    [inc.mess_id, inc.meal, inc.ist_date],
  );

  let alertId = existing.rows[0]?.id;
  if (alertId) {
    await client.query(
      `update safety_alerts
       set window_start = least(window_start, $2),
           window_end = greatest(window_end, $3),
           distinct_reporter_count = greatest(distinct_reporter_count, $4)
       where id = $1`,
      [alertId, bestWindow.start, bestWindow.end, bestWindow.residents.size],
    );
  } else {
    const inserted = await client.query<{ id: string }>(
      `insert into safety_alerts
         (kind, mess_id, meal, service_date, window_start, window_end, distinct_reporter_count, status)
       values ('cluster', $1, $2, $3::date, $4, $5, $6, 'open')
       returning id`,
      [
        inc.mess_id,
        inc.meal,
        inc.ist_date,
        bestWindow.start,
        bestWindow.end,
        bestWindow.residents.size,
      ],
    );
    alertId = inserted.rows[0]?.id;
  }

  if (!alertId) return;

  for (const linkedId of bestWindow.incidentIds) {
    await client.query(
      'insert into alert_incidents (alert_id, incident_id) values ($1, $2) on conflict do nothing',
      [alertId, linkedId],
    );
  }

  await notifyWardens(
    client,
    alertId,
    inc.id,
    'Multiple reports associated with this meal — review requested.',
  );
}

export async function evaluate(incidentId: string): Promise<void> {
  await withTx(async (client) => {
    const { rows } = await client.query<IncidentEvalRow>(
      `select id, category, severity, mess_id, meal, occurred_at, created_by,
              to_char((occurred_at at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as ist_date
       from incidents
       where id = $1`,
      [incidentId],
    );
    const inc = rows[0];
    if (!inc) return;

    await evaluateSevere(client, inc);
    await evaluateCluster(client, inc);
  });
}

export async function sweepRecentFoodIncidents(): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `select id from incidents
     where (category = 'food' or severity = 'severe')
       and occurred_at >= now() - interval '24 hours'
     order by occurred_at asc`,
  );
  for (const row of rows) {
    await evaluate(row.id);
  }
}

let listenersRegistered = false;
export function registerInsightListeners(): void {
  if (listenersRegistered) return;
  listenersRegistered = true;
  events.on('incident.created', async ({ incidentId }) => {
    await evaluate(incidentId);
  });
  events.on('incident.supported', async ({ incidentId }) => {
    await evaluate(incidentId);
  });
}

export interface AlertIncidentItem {
  id: string;
  code: number;
  status: string;
  description: string;
  occurredAt: string;
}

export interface AlertDTO {
  id: string;
  kind: 'cluster' | 'severe';
  messId: string | null;
  messName: string | null;
  meal: string | null;
  serviceDate: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  distinctReporterCount: number;
  status: 'open' | 'acknowledged' | 'resolved';
  acknowledgedByName: string | null;
  acknowledgedAt: string | null;
  outcome: string | null;
  createdAt: string;
  incidents: AlertIncidentItem[];
}

export async function listAlerts(): Promise<AlertDTO[]> {
  const { rows } = await pool.query<{
    id: string;
    kind: 'cluster' | 'severe';
    mess_id: string | null;
    mess_name: string | null;
    meal: string | null;
    service_date: Date | null;
    window_start: Date | null;
    window_end: Date | null;
    distinct_reporter_count: number;
    status: 'open' | 'acknowledged' | 'resolved';
    acknowledged_by_name: string | null;
    acknowledged_at: Date | null;
    outcome: string | null;
    created_at: Date;
  }>(
    `select sa.id, sa.kind, sa.mess_id, m.name as mess_name, sa.meal,
            sa.service_date, sa.window_start, sa.window_end,
            sa.distinct_reporter_count, sa.status,
            u.name as acknowledged_by_name, sa.acknowledged_at,
            sa.outcome, sa.created_at
     from safety_alerts sa
     left join messes m on m.id = sa.mess_id
     left join users u on u.id = sa.acknowledged_by
     order by
       case sa.status when 'open' then 0 when 'acknowledged' then 1 else 2 end,
       sa.created_at desc`,
  );

  if (rows.length === 0) return [];

  const alertIds = rows.map((r) => r.id);
  const { rows: incRows } = await pool.query<{
    alert_id: string;
    id: string;
    code: number;
    status: string;
    description: string;
    occurred_at: Date;
  }>(
    `select ai.alert_id, i.id, i.code, i.status, i.description, i.occurred_at
     from alert_incidents ai
     join incidents i on i.id = ai.incident_id
     where ai.alert_id = any($1::uuid[])
     order by i.occurred_at asc`,
    [alertIds],
  );

  const byAlert = new Map<string, AlertIncidentItem[]>();
  for (const ir of incRows) {
    const list = byAlert.get(ir.alert_id) ?? [];
    list.push({
      id: ir.id,
      code: ir.code,
      status: ir.status,
      description: ir.description,
      occurredAt: new Date(ir.occurred_at).toISOString(),
    });
    byAlert.set(ir.alert_id, list);
  }

  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    messId: r.mess_id,
    messName: r.mess_name,
    meal: r.meal,
    serviceDate: r.service_date ? new Date(r.service_date).toISOString().slice(0, 10) : null,
    windowStart: r.window_start ? new Date(r.window_start).toISOString() : null,
    windowEnd: r.window_end ? new Date(r.window_end).toISOString() : null,
    distinctReporterCount: r.distinct_reporter_count,
    status: r.status,
    acknowledgedByName: r.acknowledged_by_name,
    acknowledgedAt: r.acknowledged_at ? new Date(r.acknowledged_at).toISOString() : null,
    outcome: r.outcome,
    createdAt: new Date(r.created_at).toISOString(),
    incidents: byAlert.get(r.id) ?? [],
  }));
}

export async function ackAlert(alertId: string, userId: string): Promise<{ status: string }> {
  const { rows } = await pool.query<{ status: string }>(
    'select status from safety_alerts where id = $1',
    [alertId],
  );
  const existing = rows[0];
  if (!existing) {
    throw new AppError(404, 'NOT_FOUND', 'Alert not found.');
  }
  if (existing.status === 'resolved') {
    throw new AppError(409, 'BAD_STATE', 'Resolved alerts cannot be acknowledged.');
  }
  if (existing.status === 'open') {
    await pool.query(
      `update safety_alerts
       set status = 'acknowledged', acknowledged_by = $2, acknowledged_at = now()
       where id = $1`,
      [alertId, userId],
    );
  }
  return { status: 'acknowledged' };
}

export async function resolveAlert(
  alertId: string,
  userId: string,
  outcome: string,
): Promise<{ status: string; outcome: string }> {
  const { rows } = await pool.query<{ status: string }>(
    'select status from safety_alerts where id = $1',
    [alertId],
  );
  const existing = rows[0];
  if (!existing) {
    throw new AppError(404, 'NOT_FOUND', 'Alert not found.');
  }
  if (existing.status === 'resolved') {
    throw new AppError(409, 'BAD_STATE', 'Alert is already resolved.');
  }
  await pool.query(
    `update safety_alerts
     set status = 'resolved',
         outcome = $2,
         acknowledged_by = coalesce(acknowledged_by, $3),
         acknowledged_at = coalesce(acknowledged_at, now())
     where id = $1`,
    [alertId, outcome, userId],
  );
  return { status: 'resolved', outcome };
}

export interface RepeatHistoryDTO {
  count: number;
  firstDate: string | null;
  lastDate: string | null;
  medianAckHours: number | null;
  counts: {
    verified: number;
    unverified: number;
    open: number;
    reopened: number;
  };
  recent?: Array<{
    id: string;
    code: number;
    createdAt: string;
    status: string;
  }>;
}

export async function getRepeatHistory(params: {
  category: string;
  locationId?: string;
  messId?: string;
  includeRecent: boolean;
}): Promise<RepeatHistoryDTO> {
  const conditions: string[] = [
    'i.category = $1',
    "i.created_at >= now() - interval '90 days'",
  ];
  const values: unknown[] = [params.category];

  if (params.locationId) {
    values.push(params.locationId);
    conditions.push(`i.location_id = $${values.length}`);
  }
  if (params.messId) {
    values.push(params.messId);
    conditions.push(`i.mess_id = $${values.length}`);
  }

  const where = conditions.join(' and ');

  const summaryRes = await pool.query<{
    count: number;
    first_date: Date | null;
    last_date: Date | null;
    verified: number;
    unverified: number;
    open: number;
    reopened: number;
    median_ack_hours: number | null;
  }>(
    `with scoped as (
       select i.id, i.status, i.created_at
       from incidents i
       where ${where}
     ),
     first_ack as (
       select s.id,
              extract(epoch from (min(e.created_at) - s.created_at)) / 3600.0 as ack_hours
       from scoped s
       join incident_events e on e.incident_id = s.id and e.action = 'acknowledge'
       group by s.id, s.created_at
     )
     select
       count(*)::int as count,
       min(s.created_at) as first_date,
       max(s.created_at) as last_date,
       count(*) filter (where s.status = 'verified_closed')::int as verified,
       count(*) filter (where s.status = 'closed_unverified')::int as unverified,
       count(*) filter (where s.status in ('open','acknowledged','assigned','in_progress','waiting','awaiting_confirmation'))::int as open,
       count(*) filter (where s.status = 'reopened')::int as reopened,
       (select percentile_cont(0.5) within group (order by ack_hours) from first_ack)::float8 as median_ack_hours
     from scoped s`,
    values,
  );

  const row = summaryRes.rows[0];
  const result: RepeatHistoryDTO = {
    count: row?.count ?? 0,
    firstDate: row?.first_date ? new Date(row.first_date).toISOString() : null,
    lastDate: row?.last_date ? new Date(row.last_date).toISOString() : null,
    medianAckHours:
      row?.median_ack_hours !== null && row?.median_ack_hours !== undefined
        ? Math.round(row.median_ack_hours * 10) / 10
        : null,
    counts: {
      verified: row?.verified ?? 0,
      unverified: row?.unverified ?? 0,
      open: row?.open ?? 0,
      reopened: row?.reopened ?? 0,
    },
  };

  if (params.includeRecent) {
    const recentRes = await pool.query<{
      id: string;
      code: number;
      created_at: Date;
      status: string;
    }>(
      `select i.id, i.code, i.created_at, i.status
       from incidents i
       where ${where}
       order by i.created_at desc
       limit 5`,
      values,
    );
    result.recent = recentRes.rows.map((r) => ({
      id: r.id,
      code: r.code,
      createdAt: new Date(r.created_at).toISOString(),
      status: r.status,
    }));
  }

  return result;
}

export interface DashboardDTO {
  medianAckHours: number | null;
  medianAssignHours: number | null;
  verifiedResolutionRate: number | null;
  verifiedCount: number;
  unverifiedCount: number;
  awaitingCount: number;
  reopenRate: number | null;
  repeatRate: number | null;
  alertReviewLatencyHours: number | null;
  openByCategory: Array<{ category: string; count: number }>;
  openByBlock: Array<{ block: string; count: number }>;
}

function round1(val: number | null | undefined): number | null {
  if (val === null || val === undefined || Number.isNaN(val)) return null;
  return Math.round(val * 10) / 10;
}

export async function getDashboard(): Promise<DashboardDTO> {
  const metricsRes = await pool.query<{
    total_incidents: number;
    verified_count: number;
    unverified_count: number;
    awaiting_count: number;
    reopened_any_count: number;
    median_ack_hours: number | null;
    median_assign_hours: number | null;
    repeat_count: number;
    alert_latency_hours: number | null;
  }>(
    `with first_ack as (
       select i.id,
              extract(epoch from (min(e.created_at) - i.created_at)) / 3600.0 as hours
       from incidents i
       join incident_events e on e.incident_id = i.id and e.action = 'acknowledge'
       group by i.id, i.created_at
     ),
     first_assign as (
       select i.id,
              extract(epoch from (min(e.created_at) - i.created_at)) / 3600.0 as hours
       from incidents i
       join incident_events e on e.incident_id = i.id and e.action = 'assign'
       group by i.id, i.created_at
     ),
     repeat_groups as (
       select category, coalesce(location_id, mess_id) as place_id
       from incidents
       where created_at >= now() - interval '90 days'
         and coalesce(location_id, mess_id) is not null
       group by category, coalesce(location_id, mess_id)
       having count(*) >= 2
     )
     select
       (select count(*)::int from incidents) as total_incidents,
       (select count(*)::int from incidents where status = 'verified_closed') as verified_count,
       (select count(*)::int from incidents where status = 'closed_unverified') as unverified_count,
       (select count(*)::int from incidents where status = 'awaiting_confirmation') as awaiting_count,
       (select count(*)::int from incidents where reopen_count > 0) as reopened_any_count,
       (select percentile_cont(0.5) within group (order by hours) from first_ack)::float8 as median_ack_hours,
       (select percentile_cont(0.5) within group (order by hours) from first_assign)::float8 as median_assign_hours,
       (select count(*)::int
        from incidents i
        join repeat_groups rg
          on rg.category = i.category and rg.place_id = coalesce(i.location_id, i.mess_id)) as repeat_count,
       (select percentile_cont(0.5) within group (order by extract(epoch from (acknowledged_at - created_at)) / 3600.0)
        from safety_alerts
        where acknowledged_at is not null)::float8 as alert_latency_hours`,
  );

  const m = metricsRes.rows[0];
  const total = m?.total_incidents ?? 0;
  const verified = m?.verified_count ?? 0;
  const unverified = m?.unverified_count ?? 0;
  const awaiting = m?.awaiting_count ?? 0;
  const closedOrAwaiting = verified + unverified + awaiting;

  const catRes = await pool.query<{ category: string; count: number }>(
    `select category, count(*)::int as count
     from incidents
     where status not in ('verified_closed', 'closed_unverified')
     group by category
     order by count desc, category asc`,
  );

  const blockRes = await pool.query<{ block: string; count: number }>(
    `select coalesce(l.block, 'Mess / Unassigned') as block, count(*)::int as count
     from incidents i
     left join locations l on l.id = i.location_id
     where i.status not in ('verified_closed', 'closed_unverified')
     group by coalesce(l.block, 'Mess / Unassigned')
     order by count desc, block asc`,
  );

  return {
    medianAckHours: round1(m?.median_ack_hours),
    medianAssignHours: round1(m?.median_assign_hours),
    verifiedResolutionRate:
      closedOrAwaiting > 0 ? round1((verified / closedOrAwaiting) * 100) : null,
    verifiedCount: verified,
    unverifiedCount: unverified,
    awaitingCount: awaiting,
    reopenRate: total > 0 ? round1(((m?.reopened_any_count ?? 0) / total) * 100) : null,
    repeatRate: total > 0 ? round1(((m?.repeat_count ?? 0) / total) * 100) : null,
    alertReviewLatencyHours: round1(m?.alert_latency_hours),
    openByCategory: catRes.rows,
    openByBlock: blockRes.rows,
  };
}
