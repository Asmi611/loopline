import 'dotenv/config';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { applyTransition } from '../server/src/core/stateMachine.js';
import { applyMigrations } from './migrate.js';

const PASSWORD = 'demo1234';

function isLocalhostDb(databaseUrl: string): boolean {
  try {
    const host = new URL(databaseUrl).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

interface SeedIncidentSpec {
  key: string;
  category: string;
  severity: string;
  description: string;
  locationId: string | null;
  messId: string | null;
  meal: string | null;
  createdBy: string;
  daysAgo: number;
  hoursAgo?: number;
}

async function ensureIncident(
  client: pg.PoolClient,
  spec: SeedIncidentSpec,
): Promise<{ id: string; created: boolean }> {
  const existing = await client.query<{ id: string }>(
    'select id from incidents where created_by = $1 and idempotency_key = $2',
    [spec.createdBy, spec.key],
  );
  if (existing.rows[0]) {
    return { id: existing.rows[0].id, created: false };
  }

  const ts = new Date(
    Date.now() - spec.daysAgo * 24 * 60 * 60 * 1000 - (spec.hoursAgo ?? 0) * 60 * 60 * 1000,
  );
  const { rows } = await client.query<{ id: string }>(
    `insert into incidents
       (category, severity, description, location_id, mess_id, meal, occurred_at, created_by, idempotency_key, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $7, $7)
     returning id`,
    [
      spec.category,
      spec.severity,
      spec.description,
      spec.locationId,
      spec.messId,
      spec.meal,
      ts,
      spec.createdBy,
      spec.key,
    ],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error(`Failed to seed incident ${spec.key}`);
  return { id, created: true };
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
    process.exitCode = 1;
    return;
  }

  const resetRequested = process.argv.includes('--reset');
  if (resetRequested && !isLocalhostDb(url) && process.env.SEED_CONFIRM !== 'yes') {
    console.error(
      'Refusing --reset on a non-localhost database without SEED_CONFIRM=yes.',
    );
    process.exitCode = 1;
    return;
  }

  const pool = new pg.Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    await applyMigrations(pool);
    await client.query('begin');

    if (resetRequested) {
      await client.query(
        `truncate users, locations, messes, incidents, incident_supporters,
           incident_events, assignments, attachments, safety_alerts, alert_incidents,
           notifications restart identity cascade`,
      );
    }

    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    const userSpecs: Array<[string, string, 'resident' | 'warden' | 'admin', string | null]> = [
      ['Resident 1', 'resident1@demo.test', 'resident', 'Block A'],
      ['Resident 2', 'resident2@demo.test', 'resident', 'Block A'],
      ['Resident 3', 'resident3@demo.test', 'resident', 'Block B'],
      ['Resident 4', 'resident4@demo.test', 'resident', 'Block B'],
      ['Warden', 'warden@demo.test', 'warden', null],
      ['Admin', 'admin@demo.test', 'admin', null],
    ];
    const userIds = new Map<string, string>();
    for (const [name, email, role, block] of userSpecs) {
      const { rows } = await client.query<{ id: string }>(
        `insert into users (name, email, password_hash, role, block)
         values ($1, $2, $3, $4, $5)
         on conflict (email) do update set name = excluded.name, password_hash = excluded.password_hash
         returning id`,
        [name, email, passwordHash, role, block],
      );
      if (rows[0]) userIds.set(email, rows[0].id);
    }

    const locationIds = new Map<string, string>();
    for (const [block, floor] of [
      ['Block A', '1'],
      ['Block A', '2'],
      ['Block B', '1'],
      ['Block B', '2'],
    ]) {
      const existing = await client.query<{ id: string }>(
        'select id from locations where block = $1 and floor = $2',
        [block, floor],
      );
      if (existing.rows[0]) {
        locationIds.set(`${block}:${floor}`, existing.rows[0].id);
      } else {
        const ins = await client.query<{ id: string }>(
          'insert into locations (block, floor) values ($1, $2) returning id',
          [block, floor],
        );
        if (ins.rows[0]) locationIds.set(`${block}:${floor}`, ins.rows[0].id);
      }
    }

    const messIds = new Map<string, string>();
    for (const name of ['North Mess', 'South Mess']) {
      await client.query('insert into messes (name) values ($1) on conflict (name) do nothing', [
        name,
      ]);
      const { rows } = await client.query<{ id: string }>('select id from messes where name = $1', [
        name,
      ]);
      if (rows[0]) messIds.set(name, rows[0].id);
    }

    const r1 = userIds.get('resident1@demo.test')!;
    const r2 = userIds.get('resident2@demo.test')!;
    const r3 = userIds.get('resident3@demo.test')!;
    const r4 = userIds.get('resident4@demo.test')!;
    const wardenId = userIds.get('warden@demo.test')!;
    const locB1 = locationIds.get('Block B:1')!;
    const locA1 = locationIds.get('Block A:1')!;
    const northMess = messIds.get('North Mess')!;
    const southMess = messIds.get('South Mess')!;

    const wardenActor = { id: wardenId, role: 'warden' as const, label: 'Warden' };
    const workerActor = { id: null, role: 'worker' as const, label: 'Ravi (worker)' };
    const r1Actor = { id: r1, role: 'resident' as const, label: 'Resident' };
    const dueSoon = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    // (a) Open broken tap by resident1, Block B
    await ensureIncident(client, {
      key: 'seed:a-broken-tap',
      category: 'plumbing',
      severity: 'medium',
      description: 'Washroom tap in Block B Floor 1 is leaking continuously (synthetic demo).',
      locationId: locB1,
      messId: null,
      meal: null,
      createdBy: r1,
      daysAgo: 0,
      hoursAgo: 2,
    });

    // (b) 3 older verified/unverified plumbing incidents at the same place over 60 days
    const oldPlumbing: Array<{ key: string; daysAgo: number; verified: boolean; desc: string }> = [
      {
        key: 'seed:b-plumbing-1',
        daysAgo: 55,
        verified: true,
        desc: 'Slow drain in Block B Floor 1 washbasin (synthetic demo).',
      },
      {
        key: 'seed:b-plumbing-2',
        daysAgo: 35,
        verified: false,
        desc: 'Low water pressure in Block B Floor 1 (synthetic demo).',
      },
      {
        key: 'seed:b-plumbing-3',
        daysAgo: 15,
        verified: true,
        desc: 'Pipe joint drip near Block B Floor 1 sink (synthetic demo).',
      },
    ];
    for (const item of oldPlumbing) {
      const { id, created } = await ensureIncident(client, {
        key: item.key,
        category: 'plumbing',
        severity: 'medium',
        description: item.desc,
        locationId: locB1,
        messId: null,
        meal: null,
        createdBy: r3,
        daysAgo: item.daysAgo,
      });
      if (created) {
        await applyTransition(client, { incidentId: id, action: 'acknowledge', actor: wardenActor });
        await applyTransition(client, {
          incidentId: id,
          action: 'assign',
          actor: wardenActor,
          meta: { workerName: 'Ravi', dueAt: dueSoon },
        });
        await applyTransition(client, { incidentId: id, action: 'done', actor: workerActor });
        if (item.verified) {
          await applyTransition(client, {
            incidentId: id,
            action: 'confirm',
            actor: { id: r3, role: 'resident', label: 'Resident' },
          });
        } else {
          await applyTransition(client, {
            incidentId: id,
            action: 'timeout',
            actor: { id: null, role: 'system', label: 'System' },
          });
        }
      }
    }

    // (c) One awaiting_confirmation incident reported by resident1
    const awaiting = await ensureIncident(client, {
      key: 'seed:c-awaiting',
      category: 'electrical',
      severity: 'medium',
      description: 'Corridor tube light flickering outside Block A room (synthetic demo).',
      locationId: locA1,
      messId: null,
      meal: null,
      createdBy: r1,
      daysAgo: 1,
    });
    if (awaiting.created) {
      await applyTransition(client, {
        incidentId: awaiting.id,
        action: 'acknowledge',
        actor: wardenActor,
      });
      await applyTransition(client, {
        incidentId: awaiting.id,
        action: 'assign',
        actor: wardenActor,
        meta: { workerName: 'Suresh', dueAt: dueSoon },
      });
      await applyTransition(client, {
        incidentId: awaiting.id,
        action: 'start',
        actor: workerActor,
      });
      await applyTransition(client, {
        incidentId: awaiting.id,
        action: 'done',
        actor: workerActor,
      });
    }

    // (d) Two food reports, North Mess lunch, today, by resident2 and resident3
    await ensureIncident(client, {
      key: 'seed:d-food-1',
      category: 'food',
      severity: 'medium',
      description: 'Lunch dal tasted unusually sour at North Mess (synthetic demo).',
      locationId: null,
      messId: northMess,
      meal: 'lunch',
      createdBy: r2,
      daysAgo: 0,
      hoursAgo: 1,
    });
    await ensureIncident(client, {
      key: 'seed:d-food-2',
      category: 'food',
      severity: 'medium',
      description: 'Rice in North Mess lunch was undercooked (synthetic demo).',
      locationId: null,
      messId: northMess,
      meal: 'lunch',
      createdBy: r3,
      daysAgo: 0,
      hoursAgo: 0.5,
    });

    // (e) A few mixed statuses
    const mixedAssigned = await ensureIncident(client, {
      key: 'seed:e-mixed-assigned',
      category: 'internet',
      severity: 'high',
      description: 'Wi-Fi access point offline on Block A Floor 1 (synthetic demo).',
      locationId: locA1,
      messId: null,
      meal: null,
      createdBy: r4,
      daysAgo: 2,
    });
    if (mixedAssigned.created) {
      await applyTransition(client, {
        incidentId: mixedAssigned.id,
        action: 'assign',
        actor: wardenActor,
        meta: { workerName: 'Kiran', dueAt: dueSoon },
      });
    }

    const mixedReopened = await ensureIncident(client, {
      key: 'seed:e-mixed-reopened',
      category: 'cleanliness',
      severity: 'low',
      description: 'South Mess dining hall floor needed mopping (synthetic demo).',
      locationId: null,
      messId: southMess,
      meal: null,
      createdBy: r1,
      daysAgo: 3,
    });
    if (mixedReopened.created) {
      await applyTransition(client, {
        incidentId: mixedReopened.id,
        action: 'assign',
        actor: wardenActor,
        meta: { workerName: 'Manoj', dueAt: dueSoon },
      });
      await applyTransition(client, {
        incidentId: mixedReopened.id,
        action: 'done',
        actor: workerActor,
      });
      await applyTransition(client, {
        incidentId: mixedReopened.id,
        action: 'reopen',
        actor: r1Actor,
        reason: 'Area near water cooler is still wet',
      });
    }

    await client.query('commit');
    console.log(
      'Seed done: 6 demo accounts, locations Block A/B, messes North/South, and synthetic demo scenarios.',
    );
    console.log(`Demo password: ${PASSWORD}`);
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
