import { readdir, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pinned } from '@/lib/dates';

/** The one database interface the application uses. PGlite and node-postgres both satisfy it. */
export interface Db {
  q<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  /** Reads everything from one moment, whatever others save meanwhile. Nothing can be changed inside. */
  snapshot<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  /** Runs a script of several statements, for migrations. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

const INT8 = 20, NUMERIC = 1700, DATE = 1082, TIMESTAMP = 1114, TIMESTAMPTZ = 1184;
const num = (v: string) => {
  const n = Number(v);
  if (Number.isInteger(n) && !Number.isSafeInteger(n)) throw new Error(`Amount too large: ${v}`);
  return n;
};
const text = (v: string) => v;
const STILL = 'isolation level repeatable read, read only';
const instant = (v: string) => new Date(v).toISOString();
/** Keeps the database's record clock on the day the server is kept on. The day has been checked, so it can't hold anything but a date. */
const keepDay = async (run: (s: string) => Promise<unknown>): Promise<void> => { const d = pinned(); if (d) await run(`select set_config('newbooks.day', '${d}', false)`); };

export async function openPglite(dir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) await mkdir(path.dirname(dir), { recursive: true });
  const pg = await PGlite.create({ dataDir: dir, parsers: { [INT8]: num, [NUMERIC]: num, [DATE]: text, [TIMESTAMP]: instant, [TIMESTAMPTZ]: instant } });
  await keepDay((s) => pg.exec(s));
  type Runner = { query: (s: string, p?: any[]) => Promise<{ rows: any[] }>; exec: (s: string) => Promise<unknown> };
  const wrap = (r: Runner): Db => ({
    q: async (s, p) => (await r.query(s, p as any[])).rows,
    tx: async (fn) => nested(wrap(r), fn),
    snapshot: async (fn) => fn(wrap(r)),
    exec: async (s) => { await r.exec(s); },
    close: async () => {},
  });
  return {
    q: async (s, p) => (await pg.query(s, p as any[])).rows as any[],
    tx: (fn) => pg.transaction((t) => fn(wrap(t as unknown as Runner))) as Promise<any>,
    snapshot: (fn) => pg.transaction(async (t) => { await t.query(`set transaction ${STILL}`); return fn(wrap(t as unknown as Runner)); }) as Promise<any>,
    exec: async (s) => { await pg.exec(s); },
    close: () => pg.close(),
  };
}

/** `idle` is how many milliseconds a connection may wait for its next question before it is closed. */
export async function openPostgres(url: string, idle = 10_000): Promise<Db> {
  const { default: pg } = await import('pg');
  const types = { getTypeParser: (oid: number, format?: any) => ({ [INT8]: num, [NUMERIC]: num, [DATE]: text, [TIMESTAMP]: instant, [TIMESTAMPTZ]: instant } as any)[oid] ?? pg.types.getTypeParser(oid, format) };
  const pool = new pg.Pool({
    connectionString: url, max: Number(process.env.DATABASE_POOL_MAX ?? 10), idleTimeoutMillis: idle, types: types as any,
    // Compiling each query first is meant for ones that run for many seconds. Here it takes longer than the query does.
    onConnect: async (c: { query: (s: string) => Promise<unknown> }) => { await c.query('set jit = off'); await keepDay((s) => c.query(s)); },
  } as import('pg').PoolConfig);
  // A connection that isn't in use can be cut off, for example when the database restarts. The next question opens another.
  pool.on('error', (e) => console.error('A spare database connection was lost:', e.message));
  type Runner = { query: (s: string, p?: any[]) => Promise<{ rows: any[] }> };
  const wrap = (r: Runner): Db => ({
    q: async (s, p) => (await r.query(s, p as any[])).rows,
    tx: async (fn) => nested(wrap(r), fn),
    snapshot: async (fn) => fn(wrap(r)),
    exec: async (s) => { await r.query(s); },
    close: async () => {},
  });
  // One connection answers one question at a time, so those asked together inside a transaction go in turn.
  const inTurn = (r: Runner): Runner => { let last: Promise<unknown> = Promise.resolve(); return { query: (s, p) => { const mine = last.then(() => r.query(s, p)); last = mine.catch(() => {}); return mine; } }; };
  const during = async <T>(begin: string, fn: (db: Db) => Promise<T>): Promise<T> => {
    const held = await pool.connect(), c = inTurn(held as unknown as Runner);
    try {
      await c.query(begin);
      const out = await fn(wrap(c));
      await c.query('commit');
      return out;
    } catch (e) {
      await c.query('rollback').catch(() => {});
      throw e;
    } finally { held.release(); }
  };
  return {
    q: async (s, p) => (await pool.query(s, p as any[])).rows,
    tx: (fn) => during('begin', fn),
    snapshot: (fn) => during(`begin ${STILL}`, fn),
    exec: async (s) => { await pool.query(s); },
    close: () => pool.end(),
  };
}

/** A transaction inside a transaction becomes a savepoint, so an inner failure rolls back only itself. */
let sp = 0;
async function nested<T>(db: Db, fn: (db: Db) => Promise<T>): Promise<T> {
  const name = `sp_${++sp}`;
  await db.q(`savepoint ${name}`);
  try {
    const out = await fn(db);
    await db.q(`release savepoint ${name}`);
    return out;
  } catch (e) {
    await db.q(`rollback to savepoint ${name}`);
    throw e;
  }
}

/** Applies whatever is new, each file and the record of it together or not at all. next.config.ts makes sure the files are deployed. */
export async function migrate(db: Db, dir = path.join(process.cwd(), 'src/server/db/migrations')): Promise<string[]> {
  // Two servers may start together on one database. The second waits here, and then finds the work done.
  const alone = <T>(fn: (t: Db) => Promise<T>) => db.tx(async (t) => { await t.q('select pg_advisory_xact_lock(726001)'); return fn(t); });
  await alone((t) => t.exec('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())'));
  const done = new Set((await db.q<{ name: string }>('select name from schema_migrations')).map((r) => r.name)), applied: string[] = [];
  for (const f of (await readdir(/* turbopackIgnore: true */ dir)).filter((x) => x.endsWith('.sql') && !done.has(x)).sort()) {
    const sql = await readFile(/* turbopackIgnore: true */ `${dir}/${f}`, 'utf8');
    await alone(async (t) => {
      if ((await t.q('select 1 from schema_migrations where name = $1', [f])).length) return;
      await t.exec(sql); await t.q('insert into schema_migrations (name) values ($1)', [f]); applied.push(f);
    });
  }
  return applied;
}

export async function open(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  return url ? openPostgres(url) : openPglite(process.env.PGLITE_DIR ?? path.join(process.cwd(), '.data', 'newbooks'));
}

const g = globalThis as unknown as { __newbooks?: Promise<Db> };
/** The application's database. The embedded one migrates and, if empty, loads the demonstration data. */
export function db(): Promise<Db> {
  g.__newbooks ??= (async () => {
    const d = await open();
    await migrate(d);
    if (!process.env.DATABASE_URL && process.env.NEWBOOKS_DEMO !== 'off') {
      const [{ n }] = await d.q<{ n: number }>('select count(*) as n from organisations');
      if (n === 0) { const { seed } = await import('../seed'); await seed(d); }
    }
    return d;
  })().catch((e) => { g.__newbooks = undefined; throw e; });
  return g.__newbooks;
}
