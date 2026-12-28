import { z } from 'zod';
import type { IncidentDTO } from '../../../../shared/contract.js';
import { pool, withTx } from '../../core/db.js';
import { toIncidentDTO } from '../../core/dto.js';
import type { IncidentViewRow, Viewer } from '../../core/dto.js';
import { AppError } from '../../core/errors.js';
import { parseIncidentId } from '../incidents/service.js';

const CATEGORIES = [
  'plumbing',
  'electrical',
  'internet',
  'cleanliness',
  'furniture',
  'food',
  'safety',
  'other',
] as const;

const MEALS = ['breakfast', 'lunch', 'snacks', 'dinner'] as const;

/** Closed incidents cannot get new "me too" support. */
const CLOSED_STATUSES = ['verified_closed', 'closed_unverified'];

export interface SupportUser {
  id: string;
  name: string;
  role: 'resident' | 'warden' | 'admin';
  block: string | null;
}

export interface SupportResult {
  incidentId: string;
  added: boolean;
  supporterCount: number;
}

/**
 * Add one "me too" row. A repeat tap is a no-op and returns the same count.
 * The reporter cannot support their own incident.
 */
export async function supportIncident(options: {
  rawIncidentId: unknown;
  user: SupportUser;
}): Promise<SupportResult> {
  const incidentId = parseIncidentId(options.rawIncidentId);

  const result = await withTx(async (client) => {
    const found = await client.query<{ created_by: string; status: string }>(
      'select created_by, status from incidents where id = $1 for update',
      [incidentId],
    );
    const incident = found.rows[0];
    if (!incident) {
      throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
    }
    if (incident.created_by === options.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'The reporter cannot support their own incident.');
    }
    if (CLOSED_STATUSES.includes(incident.status)) {
      throw new AppError(409, 'BAD_STATE', 'This incident is closed. It cannot get new support.');
    }

    const inserted = await client.query(
      `insert into incident_supporters (incident_id, user_id)
       values ($1, $2)
       on conflict (incident_id, user_id) do nothing`,
      [incidentId, options.user.id],
    );
    const counted = await client.query<{ supporter_count: number }>(
      'select count(*)::int as supporter_count from incident_supporters where incident_id = $1',
      [incidentId],
    );

    return {
      added: (inserted.rowCount ?? 0) > 0,
      supporterCount: counted.rows[0]?.supporter_count ?? 0,
    };
  });
  return { incidentId, ...result };
}

const REASON_MAX = 1000;
const NO_NUL_MESSAGE = 'Use plain text. A NUL character is not allowed.';

function hasNoNul(value: string): boolean {
  return !value.includes('\u0000');
}

export const flagSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, 'Give a reason.')
    .max(REASON_MAX, 'Keep the reason under 1000 characters.')
    .refine(hasNoNul, NO_NUL_MESSAGE),
});

export type FlagInput = z.infer<typeof flagSchema>;

/** Parse the flag body and return 422 VALIDATION on any problem. */
export function parseFlagBody(body: unknown): FlagInput {
  const parsed = flagSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const message = first
      ? `${first.path.join('.') || 'body'}: ${first.message}`
      : 'Invalid body.';
    throw new AppError(422, 'VALIDATION', message);
  }
  return parsed.data;
}

export interface FlagResult {
  flagged: true;
}

/**
 * Warden flag. In one transaction: mark the incident and write one 'flag'
 * event with the same old and new state. Status, version and history do not
 * change. A second flag adds no new event. Nothing is hidden or deleted.
 */
export async function flagIncident(options: {
  rawIncidentId: unknown;
  input: FlagInput;
  user: SupportUser;
}): Promise<FlagResult> {
  const incidentId = parseIncidentId(options.rawIncidentId);

  await withTx(async (client) => {
    const found = await client.query<{ flagged: boolean; status: string }>(
      'select flagged, status from incidents where id = $1 for update',
      [incidentId],
    );
    const incident = found.rows[0];
    if (!incident) {
      throw new AppError(404, 'NOT_FOUND', 'Incident not found.');
    }
    if (incident.flagged) return;

    await client.query('update incidents set flagged = true where id = $1', [incidentId]);
    await client.query(
      `insert into incident_events
         (incident_id, actor_id, actor_role, actor_label, action, old_state, new_state, reason)
       values ($1, $2, 'warden', $3, 'flag', $4, $4, $5)`,
      [incidentId, options.user.id, options.user.name, incident.status, options.input.reason],
    );
  });

  return { flagged: true };
}

const similarQuerySchema = z.object({
  category: z.enum(CATEGORIES),
  locationId: z.uuid().optional(),
  messId: z.uuid().optional(),
  meal: z.enum(MEALS).optional(),
});

export type SimilarQuery = z.infer<typeof similarQuerySchema>;

function parseSimilarQuery(query: unknown): SimilarQuery {
  const parsed = similarQuerySchema.safeParse(query);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const message = first
      ? `${first.path.join('.') || 'query'}: ${first.message}`
      : 'Invalid query.';
    throw new AppError(422, 'VALIDATION', message);
  }
  return parsed.data;
}

const SUMMARY_COLUMNS = `
  select i.id, i.code, i.category, i.severity, i.description,
         i.location_id, l.block, l.floor, l.room,
         i.mess_id, m.name as mess_name, i.meal,
         i.status, i.version, i.due_at, i.review_at, i.occurred_at, i.created_at,
         i.created_by,
         null::text as owner_name,
         null::text as worker_name,
         null::text as reporter_name,
         (select count(*) from incident_supporters s where s.incident_id = i.id) as supporter_count,
         exists (select 1 from incident_supporters s
                  where s.incident_id = i.id and s.user_id = $1) as is_supporter,
         i.reopen_count, i.flagged
  from incidents i
  left join locations l on l.id = i.location_id
  left join messes m on m.id = i.mess_id
`;

/** A similar-incident summary hides names, room and description. */
function toSummary(row: IncidentViewRow, viewer: Viewer): IncidentDTO {
  const dto = toIncidentDTO(row, viewer);
  const place = [row.block, row.floor ? `Floor ${row.floor}` : null]
    .filter((part): part is string => Boolean(part))
    .join(', ');
  return {
    ...dto,
    description: '',
    locationId: null,
    locationText: place.length > 0 ? place : null,
    ownerName: null,
    workerName: null,
    reporterName: null,
    flagged: false,
  };
}

/**
 * Up to 5 incidents from the last 14 days that are still open. Matches the
 * same category AND either the same location block or the same mess and meal.
 * With neither a locationId nor both messId and meal, the result is empty.
 * Results are summaries only.
 */
export async function findSimilar(options: {
  query: unknown;
  viewer: Viewer;
}): Promise<IncidentDTO[]> {
  const query = parseSimilarQuery(options.query);
  const params: unknown[] = [options.viewer.id, query.category];
  const matches: string[] = [];

  if (query.locationId) {
    params.push(query.locationId);
    matches.push(`l.block = (select loc.block from locations loc where loc.id = $${params.length})`);
  }
  if (query.messId && query.meal) {
    params.push(query.messId);
    const messParam = `$${params.length}`;
    params.push(query.meal);
    matches.push(`(i.mess_id = ${messParam} and i.meal = $${params.length})`);
  }
  if (matches.length === 0) return [];

  const { rows } = await pool.query<IncidentViewRow>(
    `${SUMMARY_COLUMNS}
     where i.category = $2
       and i.status not in ('verified_closed', 'closed_unverified')
       and i.occurred_at >= now() - interval '14 days'
       and (${matches.join(' or ')})
     order by i.created_at desc, i.id desc
     limit 5`,
    params,
  );
  return rows.map((row) => toSummary(row, options.viewer));
}
