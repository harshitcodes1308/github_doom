import { sql } from "drizzle-orm";
import { db, getPglite } from "./index";
import { migrations } from "./migrations";
import { logger } from "../logger";

/**
 * Applies pending migrations statement-by-statement (works on node-postgres,
 * neon-http and PGlite). Called by scripts/db:* and lazily by the dev/test DB
 * path so `npm run dev` never needs a manual migration step.
 */
let applied = false;

export async function runMigrations(): Promise<{ appliedKeys: string[] }> {
  if (applied) return { appliedKeys: [] };
  const pglite = getPglite();

  if (pglite) {
    await pglite.exec(
      `CREATE TABLE IF NOT EXISTS _migrations (key text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
  } else {
    await db.execute(
      sql`CREATE TABLE IF NOT EXISTS _migrations (key text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
  }

  const result = await db.execute(sql`SELECT key FROM _migrations`);
  const rows = (result as unknown as { rows: { key: string }[] }).rows ?? [];
  const existing = new Set(rows.map((r) => r.key));

  const appliedKeys: string[] = [];
  for (const m of migrations) {
    if (existing.has(m.key)) continue;
    for (const stmt of m.statements) {
      if (pglite) await pglite.exec(stmt);
      else await db.execute(sql.raw(stmt));
    }
    await db.execute(sql`INSERT INTO _migrations (key) VALUES (${m.key}) ON CONFLICT DO NOTHING`);
    appliedKeys.push(m.key);
  }
  if (appliedKeys.length) logger.info("migrations applied", { keys: appliedKeys });
  applied = true;
  return { appliedKeys };
}

/** Test/dev helper: migrations + run on a fresh DB. */
export async function ensureDevDb(): Promise<void> {
  await runMigrations();
}
