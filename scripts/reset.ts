import 'dotenv/config';
import pg from 'pg';
import { applyMigrations } from './migrate.js';

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to reset the database in production.');
    process.exitCode = 1;
    return;
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
    process.exitCode = 1;
    return;
  }
  const pool = new pg.Pool({ connectionString: url });
  try {
    await pool.query('drop schema public cascade');
    await pool.query('create schema public');
    const applied = await applyMigrations(pool);
    console.log(`Database reset. Applied: ${applied.join(', ')}`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
