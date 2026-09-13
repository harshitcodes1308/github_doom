import { db } from "@/server/db";
import { ghRateStatus } from "@/server/github";
import { cache } from "@/server/cache";
import { oauthConfigured } from "@/server/auth";
import { env } from "@/server/env";
import { sql } from "drizzle-orm";

export async function GET() {
  let dbOk = false;
  try {
    await db.execute(sql`SELECT 1`);
    dbOk = true;
  } catch {
    dbOk = false;
  }
  return Response.json(
    {
      ok: dbOk,
      db: dbOk ? "up" : "down",
      oauth: oauthConfigured() ? "configured" : "unconfigured",
      cache: cache.stats(),
      github: ghRateStatus(),
      env: env.isProd ? "production" : "development",
      time: new Date().toISOString(),
    },
    { status: dbOk ? 200 : 503 },
  );
}
