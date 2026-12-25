import { readdir, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

/** The one database interface the application uses. PGlite and node-postgres both satisfy it. */
export interface Db {
  q<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const INT8 = 20, NUMERIC = 1700, DATE = 1082, TIMESTAMP = 1114, TIMESTAMPTZ = 1184;
const num = (v: string) => {
  const n = Number(v);
  if (Number.isInteger(n) && !Number.isSafeInteger(n)) throw new Error(`Amount too large: ${v}`);
  return n;
};
const text = (v: string) => v;
const instant = (v: string) => new Date(v).toISOString();

export async function openPglite(dir?: string): Promise<Db & { exec(sql: string): Promise<void> }> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) await mkdir(path.dirname(dir), { recursive: true });
  const pg = await PGlite.create({ dataDir: dir, parsers: { [INT8]: num, [NUMERIC]: num, [DATE]: text, [TIMESTAMP]: instant, [TIMESTAMPTZ]: instant } });
  type Runner = { query: (s: string, p?: any[]) => Promise<{ rows: any[] }> };
  const wrap = (r: Runner): Db => ({
    q: async (s, p) => (await r.query(s, p as any[])).rows,
    tx: async (fn) => nested(wrap(r), fn),
    close: async () => {},
  });
  return {
    q: async (s, p) => (await pg.query(s, p as any[])).rows as any[],
    tx: (fn) => pg.transaction((t) => fn(wrap(t as unknown as Runner))) as Promise<any>,
    exec: async (s) => { await pg.exec(s); },
    close: () => pg.close(),
  };
}

export async function openPostgres(url: string): Promise<Db & { exec(sql: string): Promise<void> }> {
  const { default: pg } = await import('pg');
  const types = { getTypeParser: (oid: number, format?: any) => ({ [INT8]: num, [NUMERIC]: num, [DATE]: text, [TIMESTAMP]: instant, [TIMESTAMPTZ]: instant } as any)[oid] ?? pg.types.getTypeParser(oid, format) };
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX ?? 10), types: types as any });
  type Runner = { query: (s: string, p?: any[]) => Promise<{ rows: any[] }> };
  const wrap = (r: Runner): Db => ({
    q: async (s, p) => (await r.query(s, p as any[])).rows,
    tx: async (fn) => nested(wrap(r), fn),
    close: async () => {},
  });
  return {
    q: async (s, p) => (await pool.query(s, p as any[])).rows,
    tx: async (fn) => {
      const c = await pool.connect();
      try {
        await c.query('begin');
        const out = await fn(wrap(c));
        await c.query('commit');
        return out;
      } catch (e) {
        await c.query('rollback').catch(() => {});
        throw e;
      } finally { c.release(); }
    },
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

export async function migrate(db: Db & { exec(sql: string): Promise<void> }, dir = path.join(process.cwd(), 'src/server/db/migrations')): Promise<string[]> {
  await db.exec('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const done = new Set((await db.q<{ name: string }>('select name from schema_migrations')).map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = await readFile(path.join(dir, f), 'utf8');
    if (!/^[\w.-]+$/.test(f)) throw new Error(`Unexpected migration name ${f}`);
    // One round trip, so the file and its record commit together or not at all.
    await db.exec(`begin;\n${sql}\ninsert into schema_migrations (name) values ('${f}');\ncommit;`);
    applied.push(f);
  }
  return applied;
}

export async function open(): Promise<Db & { exec(sql: string): Promise<void> }> {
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
