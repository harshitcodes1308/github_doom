import { and, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../db";
import { events, repos, tasteProfiles, sessionProfiles } from "../db/schema";
import type { TasteVector } from "../db/schema";
import { rankingConfig } from "./config";

/**
 * Taste profiles. A TasteVector is four positive weight maps + a negative map.
 * LONG-TERM profile persists per subject (`u:<id>` / `c:<clientId>`);
 * SESSION profile is rebuilt from the last ~30 minutes of session events each
 * feed request — that's what makes same-session adaptation work.
 *
 * Update path: recordTasteEvents() applies event deltas incrementally (star
 * adds its language/topic/owner/category weights); the session vector is
 * recomputed from raw events so recent behavior dominates immediately.
 */

export const EMPTY_VECTOR = (): TasteVector => ({
  language: {},
  topic: {},
  owner: {},
  category: {},
  negative: { language: {}, topic: {} },
});

type Vec = TasteVector;

function bump(map: Record<string, number>, key: string | null | undefined, w: number) {
  if (!key) return;
  map[key] = (map[key] ?? 0) + w;
}

function decayAll(map: Record<string, number>, factor: number) {
  for (const k of Object.keys(map)) {
    map[k] = map[k]! * factor;
    if (Math.abs(map[k]!) < 0.01) delete map[k];
  }
}

/** Apply one event's taste delta onto a vector (mutates). */
export function applyEventToVector(vec: Vec, ev: { type: string; repo: RepoFacts | null; weight?: number }): void {
  if (!ev.repo) return;
  const pos = rankingConfig.signalWeights as Record<string, number>;
  const neg = rankingConfig.negativeSignalWeights as Record<string, number>;
  const { language, topics, ownerLogin, categories } = ev.repo;

  // negative signals are handled first — they don't need a positive weight to exist
  if (ev.type === "not_interested") {
    bump(vec.negative.language, language, neg.not_interested ?? 8);
    for (const t of topics) bump(vec.negative.topic, t, neg.not_interested ?? 8);
    return;
  }
  if (ev.type === "unstar") {
    bump(vec.negative.language, language, neg.star_unstar ?? 5);
    for (const t of topics) bump(vec.negative.topic, t, neg.star_unstar ?? 5);
    return;
  }
  if (ev.type === "skip") {
    const fast = (ev.weight ?? 0) < 0 ? (neg.skip_fast ?? 0.5) : 0;
    if (fast) {
      bump(vec.negative.language, language, fast);
      for (const t of topics) bump(vec.negative.topic, t, fast);
    }
    return;
  }

  const w = ev.weight ?? pos[ev.type] ?? 0;
  if (w === 0) return;
  if (w > 0) {
    bump(vec.language, language, w);
    for (const t of topics) bump(vec.topic, t, w);
    bump(vec.owner, ownerLogin, w * 0.5); // owner affinity earns half weight
    for (const c of categories) bump(vec.category, c, w);
  }
}

/** Minimal repo facts needed for taste math. */
export type RepoFacts = {
  language: string | null;
  topics: string[];
  ownerLogin: string;
  categories: string[];
};

/** Incrementally update the long-term profile for a subject. */
export async function recordTasteEvents(
  subject: string,
  evs: Array<{ type: string; repo: RepoFacts | null; weight?: number }>,
): Promise<void> {
  if (!evs.length) return;
  const row = (await db.select().from(tasteProfiles).where(eq(tasteProfiles.subject, subject)).limit(1))[0];
  const vec: Vec = row?.vector ? { ...EMPTY_VECTOR(), ...row.vector, negative: { ...EMPTY_VECTOR().negative, ...row.vector.negative } } : EMPTY_VECTOR();

  // gentle decay keeps the long-term profile adaptive (90% per update batch)
  decayAll(vec.language, 0.9);
  decayAll(vec.topic, 0.9);
  decayAll(vec.owner, 0.9);
  decayAll(vec.category, 0.9);
  decayAll(vec.negative.language, 0.95);
  decayAll(vec.negative.topic, 0.95);

  for (const ev of evs) applyEventToVector(vec, ev);
  await db
    .insert(tasteProfiles)
    .values({ subject, vector: vec, updatedAt: new Date() })
    .onConflictDoUpdate({ target: tasteProfiles.subject, set: { vector: vec, updatedAt: new Date() } });
}

/** Build the session vector from the last 30 min of this session's events. */
export async function buildSessionVector(sessionId: string): Promise<Vec> {
  const since = new Date(Date.now() - 30 * 60_000);
  const rows = await db
    .select({ type: events.type, metadata: events.metadata, repoId: events.repoId })
    .from(events)
    .where(and(eq(events.sessionId, sessionId), gte(events.createdAt, since)))
    .orderBy(desc(events.createdAt))
    .limit(100);

  const vec = EMPTY_VECTOR();
  const repoIds = [...new Set(rows.map((r) => r.repoId).filter((x): x is number => x != null))];
  const facts = repoIds.length ? await repoFacts(repoIds) : new Map<number, RepoFacts>();
  for (const r of rows) {
    if (r.repoId == null) continue;
    const repo = facts.get(r.repoId) ?? null;
    applyEventToVector(vec, { type: r.type, repo });
  }
  return vec;
}

export async function repoFacts(ids: number[]): Promise<Map<number, RepoFacts>> {
  const map = new Map<number, RepoFacts>();
  if (!ids.length) return map;
  const rows = await db
    .select({ id: repos.id, language: repos.language, topics: repos.topics, ownerLogin: repos.ownerLogin, categories: repos.categories })
    .from(repos)
    .where(inArray(repos.id, ids));
  for (const r of rows) {
    map.set(r.id, { language: r.language, topics: r.topics, ownerLogin: r.ownerLogin, categories: r.categories });
  }
  return map;
}

/** Blend long-term + session vectors; session weight grows with coherence. */
export function blendVectors(longTerm: Vec, session: Vec, sessionEventCount: number): { vector: Vec; sessionWeight: number } {
  const { min, max, coherenceThreshold } = rankingConfig.sessionBlend;
  // coherence = fraction of session events sharing the dominant session language
  const langCounts = new Map<string, number>();
  for (const [l, w] of Object.entries(session.language)) langCounts.set(l, (langCounts.get(l) ?? 0) + w);
  const dominant = Math.max(0, ...langCounts.values());
  const total = Object.values(session.language).reduce((a, b) => a + b, 0);
  const coherent = total > 0 && dominant / total >= 0.6 ? Math.min(sessionEventCount, coherenceThreshold) : 0;
  const sessionWeight = min + ((max - min) * coherent) / coherenceThreshold;

  const mix = (a: Record<string, number>, b: Record<string, number>) => {
    const out: Record<string, number> = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v * sessionWeight * 2; // session is dense → scale up
    return out;
  };
  return {
    vector: {
      language: mix(longTerm.language, session.language),
      topic: mix(longTerm.topic, session.topic),
      owner: mix(longTerm.owner, session.owner),
      category: mix(longTerm.category, session.category),
      negative: {
        language: mix(longTerm.negative.language, session.negative.language),
        topic: mix(longTerm.negative.topic, session.negative.topic),
      },
    },
    sessionWeight,
  };
}

export async function loadBlendedProfile(subject: string, sessionId: string | null): Promise<{ vector: Vec; sessionWeight: number }> {
  const row = (await db.select().from(tasteProfiles).where(eq(tasteProfiles.subject, subject)).limit(1))[0];
  const longTerm: Vec = row?.vector ?? EMPTY_VECTOR();
  if (!sessionId) return { vector: longTerm, sessionWeight: 0 };
  const session = await buildSessionVector(sessionId);
  const sessionEvents = Object.values(session.language).reduce((a, b) => a + b, 0);
  if (sessionEvents === 0) return { vector: longTerm, sessionWeight: 0 };
  return blendVectors(longTerm, session, sessionEvents);
}

/** Normalize a weight map into 0..1 affinities using a soft saturating function. */
export function affinity(weights: Record<string, number>, key: string | null | undefined): number {
  if (!key) return 0;
  const w = weights[key] ?? 0;
  if (w <= 0) return 0;
  return 1 - Math.exp(-w / 4); // saturates: 4 → .63, 8 → .86, 16 → .98
}

export function negativeAffinity(weights: Record<string, number>, keys: string[]): number {
  let w = 0;
  for (const k of keys) w += weights[k] ?? 0;
  if (w <= 0) return 0;
  return Math.min(1, w / 8);
}
