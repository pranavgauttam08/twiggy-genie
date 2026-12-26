import { readFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { config } from "../config.ts";

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** Real Postgres when DATABASE_URL is set, otherwise embedded Postgres (PGlite) with the same SQL. */
export async function openDb(opts: { url?: string; dir?: string } = {}): Promise<Db> {
  const url = opts.url ?? config.databaseUrl;
  const db = url ? openPg(url) : await openPglite(opts.dir ?? config.dataDir);
  await db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  return db;
}

function openPg(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return {
    async query(sql, params) {
      return (await pool.query(sql, params as any[])).rows as any[];
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({ query: async (s, p) => (await client.query(s, p as any[])).rows as any[] });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    async exec(sql) {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}

async function openPglite(dir: string): Promise<Db> {
  const memory = dir === "memory://";
  if (!memory) mkdirSync(dir, { recursive: true });
  const lite = new PGlite(memory ? undefined : dir);
  await lite.waitReady;
  return {
    async query(sql, params) {
      return (await lite.query(sql, params as any[])).rows as any[];
    },
    async tx(fn) {
      return (await lite.transaction(async (t) =>
        fn({ query: async (s, p) => (await t.query(s, p as any[])).rows as any[] }),
      )) as any;
    },
    async exec(sql) {
      await lite.exec(sql);
    },
    close: () => lite.close(),
  };
}
