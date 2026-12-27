import 'dotenv/config';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { applyMigrations } from './migrate.js';

const PASSWORD = 'demo1234';

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
    process.exitCode = 1;
    return;
  }
  const pool = new pg.Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    await applyMigrations(pool);
    await client.query('begin');

    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    const users: Array<[string, string, 'resident' | 'warden' | 'admin', string | null]> = [
      ['Resident 1', 'resident1@demo.test', 'resident', 'Block A'],
      ['Resident 2', 'resident2@demo.test', 'resident', 'Block A'],
      ['Resident 3', 'resident3@demo.test', 'resident', 'Block B'],
      ['Resident 4', 'resident4@demo.test', 'resident', 'Block B'],
      ['Warden', 'warden@demo.test', 'warden', null],
      ['Admin', 'admin@demo.test', 'admin', null],
    ];
    for (const [name, email, role, block] of users) {
      await client.query(
        `insert into users (name, email, password_hash, role, block)
         values ($1, $2, $3, $4, $5)
         on conflict (email) do update set name = excluded.name, password_hash = excluded.password_hash`,
        [name, email, passwordHash, role, block],
      );
    }

    for (const [block, floor] of [
      ['Block A', '1'],
      ['Block A', '2'],
      ['Block B', '1'],
      ['Block B', '2'],
    ]) {
      const exists = await client.query('select 1 from locations where block = $1 and floor = $2', [
        block,
        floor,
      ]);
      if (exists.rowCount === 0) {
        await client.query('insert into locations (block, floor) values ($1, $2)', [block, floor]);
      }
    }

    for (const name of ['North Mess', 'South Mess']) {
      await client.query('insert into messes (name) values ($1) on conflict (name) do nothing', [name]);
    }

    await client.query('commit');
    console.log('Seed done: 6 demo accounts, locations Block A/B, messes North Mess and South Mess.');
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
