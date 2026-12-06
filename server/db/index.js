import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

function quoteIdentifier(name) {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Create the app database if it does not exist yet (first start).
 *
 * It is cloned from template0 rather than the default template1. If the
 * operating system's text-collation library was upgraded since Postgres was
 * installed, template1 still records the old version and Postgres refuses to
 * create anything from it ("collation version mismatch"). template0 carries no
 * recorded version, so it works either way and gives the same locale.
 */
export async function ensureDatabase(config) {
    const client = new pg.Client({ ...config.pg, database: 'postgres' });
    await client.connect();
    try {
        const { rows } = await client.query('select 1 from pg_database where datname = $1', [config.appDatabase]);
        if (rows.length === 0) {
            await client.query(`create database ${quoteIdentifier(config.appDatabase)} template template0`);
        }
    } finally {
        await client.end();
    }
}

export function createAppPool(config) {
  return new pg.Pool({ ...config.pg, database: config.appDatabase, max: 8 });
}

/** True for a statement that only reads: a plain lookup. */
const isLookup = (statement) => {
  const sql = String(typeof statement === 'string' ? statement : statement?.text || '')
    .trim()
    .toLowerCase();
  return /^select\b/.test(sql);
};

/**
 * Connection to the people database (candidates, contacts, schools).
 *
 * It is read-only twice over. The server refuses every write on it, and on
 * top of that this app refuses to send anything but a lookup through it, so
 * a mistake in this app cannot change the people database.
 *
 * Idle connections are dropped after a few seconds on purpose, so the app
 * never keeps a hold on the database while nothing is being looked up.
 */
export function createPeoplePool(config) {
  const pool = new pg.Pool({
    ...config.pg,
    database: config.peopleDatabase,
    max: 3,
    idleTimeoutMillis: 3000,
    options: '-c default_transaction_read_only=on',
  });
  const query = pool.query.bind(pool);
  pool.query = (text, ...rest) => {
    if (!isLookup(text)) return Promise.reject(new Error('The people database can only be read, never written, by this app.'));
    return query(text, ...rest);
  };
  return pool;
}

/** Apply every not-yet-applied file in `server/migrations`, each in its own transaction. */
export async function migrate(pool) {
  await pool.query(`create table if not exists schema_migrations (
        name        text primary key,
        applied_at  timestamptz not null default now()
    )`);

  const { rows } = await pool.query('select name from schema_migrations');
  const applied = new Set(rows.map((row) => row.name));
  const files = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
      await client.query('insert into schema_migrations (name) values ($1)', [file]);
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw new Error(`Migration ${file} failed: ${err.message}`);
    } finally {
      client.release();
    }
  }
  return files.length;
}
