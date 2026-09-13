import { z } from "zod";
import { db } from "./db";
import { events, repos } from "./db/schema";
import { eq, inArray } from "drizzle-orm";
import { recordTasteEvents } from "./reco/profiles";
import { limited } from "./rate-limit";
import { logger } from "./logger";

/**
 * Event ingestion. The schema IS the analytics contract — the client tracker
 * sends batches; we validate, persist, and fold strong signals into the
 * subject's long-term taste profile. Writes are awaited (they're fast) but the
 * route returns 204 immediately; nothing here ever blocks the feed UI.
 */
export const EVENT_TYPES = [
  "impression", "dwell", "skip", "scroll_back",
  "star", "unstar", "save", "unsave",
  "readme_open", "readme_dwell", "openGithub", "share",
  "comment", "comment_vote", "follow_builder",
  "not_interested", "report",
] as const;

const eventSchema = z.object({
  type: z.enum(EVENT_TYPES),
  repoFullName: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).optional(),
  feedType: z.string().max(20).optional(),
  position: z.number().int().min(0).max(10000).optional(),
  requestId: z.string().max(80).optional(),
  candidateSource: z.string().max(30).optional(),
  dwellMs: z.number().int().min(0).max(3_600_000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const batchSchema = z.object({
  sessionId: z.string().min(8).max(80),
  events: z.array(eventSchema).min(1).max(50),
});

/** Signals strong enough to update the long-term profile immediately. */
const TASTE_SIGNALS = new Set(["star", "unstar", "save", "unsave", "not_interested", "share", "openGithub"]);

export async function ingestEventBatch(
  subject: { userId: number | null; clientId: string | null },
  sessionId: string,
  batch: z.infer<typeof batchSchema>,
): Promise<number> {
  const fullNames = [...new Set(batch.events.map((e) => e.repoFullName).filter((x): x is string => !!x))];
  const repoRows = fullNames.length
    ? await db.select({ id: repos.id, fullName: repos.fullName, language: repos.language, topics: repos.topics, ownerLogin: repos.ownerLogin, categories: repos.categories }).from(repos).where(inArray(repos.fullName, fullNames))
    : [];
  const repoByName = new Map(repoRows.map((r) => [r.fullName, r]));

  const rows = batch.events.map((e) => ({
    userId: subject.userId,
    clientId: subject.clientId,
    sessionId,
    repoId: e.repoFullName ? (repoByName.get(e.repoFullName)?.id ?? null) : null,
    type: e.type,
    feedType: e.feedType,
    position: e.position,
    requestId: e.requestId,
    candidateSource: e.candidateSource,
    metadata: {
      ...(e.metadata ?? {}),
      ...(e.dwellMs != null ? { dwellMs: e.dwellMs } : {}),
    },
  }));
  if (rows.length) await db.insert(events).values(rows);

  // fold strong signals into the long-term taste profile (fire-and-forget-safe)
  if (subject.userId || subject.clientId) {
    const subjectKey = subject.userId ? `u:${subject.userId}` : `c:${subject.clientId}`;
    const tasteEvents = batch.events
      .filter((e) => TASTE_SIGNALS.has(e.type))
      .map((e) => {
        const repo = e.repoFullName ? (repoByName.get(e.repoFullName) ?? null) : null;
        if (!repo) return null;
        return {
          type: e.type,
          repo: { language: repo.language, topics: repo.topics, ownerLogin: repo.ownerLogin, categories: repo.categories },
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    if (tasteEvents.length) {
      try {
        await recordTasteEvents(subjectKey, tasteEvents);
      } catch (e) {
        logger.warn("taste update failed", { err: (e as Error).message });
      }
    }
  }
  return rows.length;
}

export async function eventRateLimit(subjectKey: string): Promise<Response | null> {
  return limited(`events:${subjectKey}`, 120, 60_000);
}

export async function repoIdByFullName(fullName: string): Promise<number | null> {
  const row = (await db.select({ id: repos.id }).from(repos).where(eq(repos.fullName, fullName)).limit(1))[0];
  return row?.id ?? null;
}
