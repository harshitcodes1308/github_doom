import { sql } from "drizzle-orm";
import fs from "node:fs";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzleNeonHttp } from "drizzle-orm/neon-http";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { neon } from "@neondatabase/serverless";
import { env } from "@/server/env";
import * as schema from "./schema";
import { logger } from "@/server/logger";

/**
 * One drizzle instance, three drivers (see ULTRA_ARCHITECTURE §3):
 *  1. Neon URL   -> neon-http (fetch-based, ideal on Vercel)
 *  2. other URL  -> node-postgres (Docker/Supabase/RDS)
 *  3. no URL     -> PGlite file at .data/dev.db (zero-setup dev; :memory: in tests)
 * The drizzle query API is identical across drivers; avoid interactive
 * transactions in request paths (neon-http can't run them).
 */
export type Db = NodePgDatabase<typeof schema>;

let _db: Db | null = null;
let _pglite: PGlite | null = null;

function createDb(): { db: Db; kind: "neon-http" | "node-postgres" | "pglite" } {
  const url = env.databaseUrl;
  if (env.memoryDb) {
    const pglite = new PGlite();
    _pglite = pglite;
    return { db: drizzlePglite(pglite, { schema }) as unknown as Db, kind: "pglite" };
  }
  if (url && /neon\.tech|neon\.build/i.test(url)) {
    return { db: drizzleNeonHttp(neon(url), { schema }) as unknown as Db, kind: "neon-http" };
  }
  if (url) {
    const pool = new pg.Pool({
      connectionString: url,
      max: env.isProd ? 10 : 5,
      ssl: url.includes("localhost") || url.includes("127.0.0.1") ? undefined : { rejectUnauthorized: false },
    });
    return { db: drizzle(pool, { schema }), kind: "node-postgres" };
  }
  // local dev: file-backed embedded Postgres (PGlite needs the parent dir to exist)
  fs.mkdirSync(".data", { recursive: true });
  const pglite = new PGlite(".data/dev.db");
  _pglite = pglite;
  return { db: drizzlePglite(pglite, { schema }) as unknown as Db, kind: "pglite" };
}

export function getDb(): Db {
  if (!_db) {
    const { db, kind } = createDb();
    _db = db;
    logger.info("db driver", { kind });
  }
  return _db;
}

export function getPglite(): PGlite | null {
  return _pglite;
}

/** Lazily-resolving proxy so `import { db }` never constructs at module load. */
export const db = new Proxy({} as Db, {
  get(_t, prop, receiver) {
    return Reflect.get(getDb(), prop, receiver);
  },
});

/** Raw statement execute that works on every driver. Single statements only. */
export async function rawExec(statement: string): Promise<void> {
  if (_pglite) {
    await _pglite.exec(statement);
    return;
  }
  await getDb().execute(sql.raw(statement));
}
