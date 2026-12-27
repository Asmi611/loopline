import 'dotenv/config';
import { createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { applyMigrations } from '../../scripts/migrate.js';
import { pool } from '../src/core/db.js';
import type { Status } from '../../shared/contract.js';

const TEST_URL = process.env.TEST_DATABASE_URL;
if (!TEST_URL) {
  throw new Error('TEST_DATABASE_URL is missing. Tests wipe the database, so they refuse to run.');
}
if (TEST_URL === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL equals DATABASE_URL. Tests wipe the database, so they refuse to run.');
}

const DEMO_PASSWORD = 'demo1234';
const passwordHash = bcrypt.hashSync(DEMO_PASSWORD, 4);

export type TestRole = 'resident' | 'warden' | 'admin';

export interface TestUser {
  id: string;
  name: string;
  email: string;
  role: TestRole;
  block: string | null;
  password: string;
}

export interface TestLocation {
  id: string;
  block: string;
  floor: string | null;
  room: string | null;
}

export interface TestMess {
  id: string;
  name: string;
}

export interface TestIncident {
  id: string;
  code: number;
  status: Status;
  version: number;
  created_by: string;
  [key: string]: unknown;
}

export interface TestAssignment {
  id: string;
  incident_id: string;
  worker_name: string;
  token: string;
  expires_at: Date;
  [key: string]: unknown;
}

/** Apply migrations, then empty every table. */
export async function resetDb(): Promise<void> {
  await applyMigrations(pool);
  await pool.query(
    `truncate users, locations, messes, incidents, incident_supporters,
       incident_events, assignments, attachments, safety_alerts, alert_incidents,
       notifications restart identity cascade`,
  );
}

export async function makeUser(
  role: TestRole,
  overrides: Partial<TestUser> = {},
): Promise<TestUser> {
  const email = overrides.email ?? `${role}-${randomUUID()}@demo.test`;
  const { rows } = await pool.query<TestUser>(
    `insert into users (name, email, password_hash, role, block)
     values ($1, $2, $3, $4, $5)
     returning id, name, email, role, block`,
    [overrides.name ?? `Test ${role}`, email, passwordHash, role, overrides.block ?? null],
  );
  const row = rows[0];
  if (!row) throw new Error('Could not create user');
  return { ...row, password: DEMO_PASSWORD };
}

export async function makeLocation(
  overrides: Partial<Pick<TestLocation, 'block' | 'floor' | 'room'>> = {},
): Promise<TestLocation> {
  const { rows } = await pool.query<TestLocation>(
    `insert into locations (block, floor, room) values ($1, $2, $3)
     returning id, block, floor, room`,
    [overrides.block ?? 'Block A', overrides.floor ?? null, overrides.room ?? null],
  );
  const row = rows[0];
  if (!row) throw new Error('Could not create location');
  return row;
}

export async function makeMess(name = `Test Mess ${randomUUID().slice(0, 8)}`): Promise<TestMess> {
  const { rows } = await pool.query<TestMess>(
    'insert into messes (name) values ($1) returning id, name',
    [name],
  );
  const row = rows[0];
  if (!row) throw new Error('Could not create mess');
  return row;
}

export interface IncidentOverrides {
  category?: string;
  severity?: string;
  description?: string;
  location_id?: string | null;
  mess_id?: string | null;
  meal?: string | null;
  created_by?: string;
  occurred_at?: string;
  due_at?: string | null;
  review_at?: string | null;
  owner_id?: string | null;
  reopen_count?: number;
  flagged?: boolean;
}

export async function makeIncident(
  overrides: IncidentOverrides = {},
  options: { status?: Status } = {},
): Promise<TestIncident> {
  const reporter = overrides.created_by ?? (await makeUser('resident')).id;
  const category = overrides.category ?? 'plumbing';
  const needsMess = category === 'food';
  const messId = needsMess ? overrides.mess_id ?? (await makeMess()).id : overrides.mess_id ?? null;
  const meal = needsMess ? overrides.meal ?? 'lunch' : overrides.meal ?? null;

  const { rows } = await pool.query<TestIncident>(
    `insert into incidents
       (category, severity, description, location_id, mess_id, meal, status,
        created_by, occurred_at, due_at, review_at, owner_id, reopen_count, flagged)
     values ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9::timestamptz, now()),
             $10, $11, $12, $13, $14)
     returning *`,
    [
      category,
      overrides.severity ?? 'medium',
      overrides.description ?? 'Synthetic test incident',
      overrides.location_id ?? null,
      messId,
      meal,
      options.status ?? 'open',
      reporter,
      overrides.occurred_at ?? null,
      overrides.due_at ?? null,
      overrides.review_at ?? null,
      overrides.owner_id ?? null,
      overrides.reopen_count ?? 0,
      overrides.flagged ?? false,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('Could not create incident');
  return row;
}

/** Create an assignment row. The raw token is returned, only its hash is stored. */
export async function makeAssignment(
  incidentId: string,
  options: { token?: string; workerName?: string; createdBy?: string; expiresAt?: Date } = {},
): Promise<TestAssignment> {
  const token = options.token ?? randomUUID().replace(/-/g, '');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const creator = options.createdBy ?? (await makeUser('warden')).id;
  const expiresAt = options.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000);
  const workerName = options.workerName ?? 'Test Worker';

  const { rows } = await pool.query<TestAssignment>(
    `insert into assignments
       (incident_id, worker_name, token_hash, expires_at, created_by)
     values ($1, $2, $3, $4, $5)
     returning id, incident_id, worker_name, expires_at`,
    [incidentId, workerName, tokenHash, expiresAt, creator],
  );
  const row = rows[0];
  if (!row) throw new Error('Could not create assignment');
  return { ...row, token };
}

/** Attach the demo user header used by the auth stub. */
export function asUser<T extends { set(field: string, value: string): T }>(
  agent: T,
  user: { email: string },
): T {
  return agent.set('X-Demo-User', user.email);
}
