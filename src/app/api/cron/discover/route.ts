import { discoverRepos, refreshRepoStats, recomputeVelocity } from "@/server/ingest";
import { jerr } from "@/server/api";
import { env } from "@/server/env";
import { logger } from "@/server/logger";

/**
 * Vercel Cron entry point: corpus discovery + tiered stat refresh + velocity.
 * POST /api/cron/discover — auth via Authorization: Bearer <CRON_SECRET>
 * (Vercel Cron sends this automatically when CRON_SECRET is set).
 */
export async function POST(req: Request) {
  if (env.cronSecret) {
    const auth = req.headers.get("authorization") || "";
    if (auth !== `Bearer ${env.cronSecret}`) return jerr(401, "unauthorized");
  } else if (env.isProd) {
    return jerr(401, "cron_secret_required");
  }
  const kind = new URL(req.url).searchParams.get("kind") || "all";
  try {
    const out: Record<string, number> = {};
    if (kind === "all" || kind === "discover") out.discovered = await discoverRepos();
    if (kind === "all" || kind === "refresh") out.refreshed = await refreshRepoStats();
    if (kind === "all" || kind === "velocity") out.velocity = await recomputeVelocity();
    logger.info("cron run", { kind, ...out });
    return Response.json({ ok: true, ...out });
  } catch (e) {
    logger.error("cron failed", { err: (e as Error).message });
    return jerr(500, "cron_failed");
  }
}
