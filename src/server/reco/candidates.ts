import { and, desc, eq, gte, inArray, ne, notInArray, or, sql, gt, lte } from "drizzle-orm";
import { db } from "../db";
import { comments, events, follows, repoSubmissions, repos, userRepoState } from "../db/schema";
import type { CandidateInput } from "./rank";

/**
 * STAGE B — candidate generation. Independent pools retrieved cheaply from OUR
 * corpus (never a live GitHub call), each carrying {source, sourceScore, reason}.
 * Logged-out subjects get editorial pools only (trending/rising/fresh/community).
 */

export type PoolArgs = {
  subject: string; // `u:<id>` | `c:<client>`
  userId: number | null;
  clientId: string | null;
  excludeRepoIds: number[];
  poolSize: number;
};

const REPO_COLS = {
  id: repos.id,
  fullName: repos.fullName,
  ownerLogin: repos.ownerLogin,
  description: repos.description,
  language: repos.language,
  topics: repos.topics,
  categories: repos.categories,
  stars: repos.stars,
  qualityScore: repos.qualityScore,
  velocity24h: repos.velocity24h,
  githubCreatedAt: repos.githubCreatedAt,
};

export async function generateCandidates(args: PoolArgs): Promise<CandidateInput[]> {
  const [taste, topic, collab, social, trending, rising, fresh, community, continuation, serendipity] =
    await Promise.all([
      args.userId ? tasteCandidates(args) : Promise.resolve([]),
      args.userId || args.clientId ? topicCandidates(args) : Promise.resolve([]),
      args.userId ? collaborativeCandidates(args) : Promise.resolve([]),
      args.userId ? socialCandidates(args) : Promise.resolve([]),
      trendingCandidates(args),
      risingCandidates(args),
      freshCandidates(args),
      communityCandidates(args),
      args.userId ? continuationCandidates(args) : Promise.resolve([]),
      serendipityCandidates(args),
    ]);

  const merged = new Map<number, CandidateInput>();
  for (const pool of [taste, continuation, collab, social, topic, community, rising, fresh, trending, serendipity]) {
    for (const c of pool) {
      const existing = merged.get(c.repoId);
      // first pool in priority order wins; track strongest sourceScore
      if (!existing) merged.set(c.repoId, c);
      else if (c.sourceScore > existing.sourceScore) existing.sourceScore = c.sourceScore;
    }
  }
  return [...merged.values()];
}

const notExcluded = (col: typeof repos.id, ids: number[]) => (ids.length ? notInArray(col, ids) : undefined);

/** Single text[] param for Postgres array-overlap (drizzle spreads raw arrays). */
const arrayOf = (values: string[]) => sql`ARRAY[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::text[]`;

// --- editorial pools (everyone) ------------------------------------------------------

export async function trendingCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  const rows = await db
    .select(REPO_COLS)
    .from(repos)
    .where(and(eq(repos.archived, false), notExcluded(repos.id, a.excludeRepoIds)))
    .orderBy(desc(repos.stars))
    .limit(a.poolSize);
  return rows.map((r) => ({
    repoId: r.id,
    source: "trending",
    sourceScore: 0.5 + Math.min(0.5, Math.log10(1 + r.stars) / 12),
    reason: "Popular on GitHub right now",
  }));
}

export async function risingCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  const rows = await db
    .select(REPO_COLS)
    .from(repos)
    .where(and(eq(repos.archived, false), gt(repos.velocity24h, 0), notExcluded(repos.id, a.excludeRepoIds)))
    .orderBy(desc(repos.velocity24h))
    .limit(a.poolSize);
  return rows.map((r) => ({
    repoId: r.id,
    source: "rising",
    sourceScore: 0.6 + Math.min(0.4, Math.log10(1 + r.velocity24h) / 6),
    reason: "Gaining stars fast right now",
  }));
}

export async function freshCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  const cutoff = new Date(Date.now() - 30 * 86400000);
  const rows = await db
    .select(REPO_COLS)
    .from(repos)
    .where(
      and(
        eq(repos.archived, false),
        gte(repos.githubCreatedAt, cutoff),
        gte(repos.qualityScore, 0.4),
        notExcluded(repos.id, a.excludeRepoIds),
      ),
    )
    .orderBy(desc(repos.githubCreatedAt))
    .limit(a.poolSize);
  return rows.map((r) => ({
    repoId: r.id,
    source: "fresh",
    sourceScore: 0.55,
    reason: "Promising new project",
  }));
}

export async function communityCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  const rows = await db
    .select({ ...REPO_COLS, submittedAt: repoSubmissions.createdAt, note: repoSubmissions.note })
    .from(repoSubmissions)
    .innerJoin(repos, eq(repos.id, repoSubmissions.repoId))
    .where(notExcluded(repos.id, a.excludeRepoIds))
    .orderBy(desc(repoSubmissions.createdAt))
    .limit(a.poolSize);
  return rows.map((r) => ({
    repoId: r.id,
    source: "community",
    sourceScore: 0.65,
    reason: r.note ? `Pushed by a builder: ${r.note}` : "Pushed by a builder on GitHub Doom",
  }));
}

export async function serendipityCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  const rows = await db
    .select(REPO_COLS)
    .from(repos)
    .where(
      and(eq(repos.archived, false), gte(repos.qualityScore, 0.5), gte(repos.stars, 30), notExcluded(repos.id, a.excludeRepoIds)),
    )
    .orderBy(sql`random()`)
    .limit(Math.max(6, Math.floor(a.poolSize * 0.25)));
  return rows.map((r) => ({
    repoId: r.id,
    source: "serendipity",
    sourceScore: 0.35,
    reason: "Wildcard recommendation",
  }));
}

// --- personalized pools (known subject) ----------------------------------------------

async function tasteVectorOf(a: PoolArgs): Promise<Record<string, number>> {
  if (a.userId) {
    const rows = await db.execute(
      sql`SELECT vector->'language' AS l, vector->'topic' AS t FROM taste_profiles WHERE subject = ${a.subject}`,
    );
    const r0 = (rows as unknown as { rows?: Array<{ l: Record<string, number>; t: Record<string, number> }> }).rows?.[0];
    if (!r0) return {};
    const merged: Record<string, number> = {};
    for (const [k, v] of Object.entries(r0.l ?? {})) merged[k] = v;
    for (const [k, v] of Object.entries(r0.t ?? {})) merged[k] = (merged[k] ?? 0) + v * 0.5;
    return merged;
  }
  // anonymous: rebuild from recent client events (lightweight version)
  const rows = await db
    .select({ type: events.type, repoId: events.repoId })
    .from(events)
    .where(and(eq(events.clientId, a.clientId!), inArray(events.type, ["star", "save", "share", "openGithub", "readme_open"])))
    .orderBy(desc(events.createdAt))
    .limit(50);
  if (!rows.length) return {};
  const repoIds = [...new Set(rows.map((r) => r.repoId).filter((x): x is number => x != null))];
  const repoRows = repoIds.length
    ? await db.select({ language: repos.language, topics: repos.topics }).from(repos).where(inArray(repos.id, repoIds))
    : [];
  const w: Record<string, number> = {};
  for (const r of repoRows) {
    if (r.language) w[r.language] = (w[r.language] ?? 0) + 3;
    for (const t of r.topics) w[t] = (w[t] ?? 0) + 1.5;
  }
  return w;
}

/** Taste candidates: repos matching the subject's top languages/topics. */
export async function tasteCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  const weights = await tasteVectorOf(a);
  const top = Object.entries(weights)
    .filter(([, w]) => w > 0)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 12)
    .map(([k]) => k);
  if (!top.length) return [];
  const maxW = Math.max(...Object.values(weights));
  const rows = await db
    .select(REPO_COLS)
    .from(repos)
    .where(
      and(
        eq(repos.archived, false),
        or(inArray(repos.language, top), sql`${repos.topics} && ${arrayOf(top)}`, sql`${repos.categories} && ${arrayOf(top)}`),
        notExcluded(repos.id, a.excludeRepoIds),
      ),
    )
    .orderBy(desc(repos.qualityScore))
    .limit(a.poolSize);
  return rows.map((r) => {
    const keys = [r.language, ...r.topics.slice(0, 4), ...r.categories].filter((k): k is string => !!k);
    const w = keys.reduce((m, k) => m + (weights[k] ?? 0), 0);
    return {
      repoId: r.id,
      source: "taste",
      sourceScore: Math.min(1, 0.3 + 0.7 * (w / (maxW || 1))),
      reason: `Matches your interest in ${keys.sort((x, y) => (weights[y] ?? 0) - (weights[x] ?? 0))[0] ?? "your stack"}`,
    };
  });
}

export async function topicCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  const weights = await tasteVectorOf(a);
  const top = Object.entries(weights)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 6)
    .map(([k]) => k);
  if (!top.length) return [];
  const rows = await db
    .select(REPO_COLS)
    .from(repos)
    .where(and(eq(repos.archived, false), or(sql`${repos.topics} && ${arrayOf(top)}`, inArray(repos.language, top)), notExcluded(repos.id, a.excludeRepoIds)))
    .orderBy(desc(repos.velocity24h))
    .limit(a.poolSize);
  return rows.map((r) => ({
    repoId: r.id,
    source: "topic",
    sourceScore: 0.55,
    reason: `Trending in ${top[0]}`,
  }));
}

/** Collaborative: repos positively engaged by taste-neighbors. Uses the co-like matrix. */
export async function collaborativeCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  if (!a.userId) return [];
  const result = await db.execute(sql`
    WITH my_likes AS (
      SELECT repo_id FROM events WHERE user_id = ${a.userId} AND type IN ('star','save')
      ORDER BY created_at DESC LIMIT 100
    ),
    neighbors AS (
      SELECT e.user_id AS nid, COUNT(*) AS shared
      FROM events e
      JOIN my_likes m ON m.repo_id = e.repo_id
      WHERE e.type IN ('star','save') AND e.user_id <> ${a.userId}
      GROUP BY e.user_id
      ORDER BY shared DESC
      LIMIT 20
    ),
    theirs AS (
      SELECT e.repo_id, SUM(n.shared) AS strength, COUNT(DISTINCT e.user_id) AS people
      FROM events e
      JOIN neighbors n ON n.nid = e.user_id
      WHERE e.type IN ('star','save')
        AND e.repo_id NOT IN (SELECT repo_id FROM my_likes)
      GROUP BY e.repo_id
      HAVING COUNT(DISTINCT e.user_id) >= 2
    )
    SELECT t.repo_id, LEAST(1.0, t.strength / 50.0) AS score
    FROM theirs t
    ORDER BY t.strength DESC
    LIMIT ${a.poolSize}
  `);
  const rows = (result as unknown as { rows?: Array<{ repo_id: number; score: number }> }).rows ?? [];
  if (!rows.length) return [];
  const repoIds = rows.map((r) => Number(r.repo_id));
  const valid = await db.select({ id: repos.id }).from(repos).where(inArray(repos.id, repoIds));
  const validSet = new Set(valid.map((v) => v.id));
  return rows
    .filter((r) => validSet.has(Number(r.repo_id)) && !a.excludeRepoIds.includes(Number(r.repo_id)))
    .map((r) => ({
      repoId: Number(r.repo_id),
      source: "collaborative",
      sourceScore: Number(r.score),
      reason: "Popular among users with taste like yours",
    }));
}

export async function socialCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  if (!a.userId) return [];
  const rows = await db
    .select({ ...REPO_COLS, followed: follows.followeeId })
    .from(follows)
    .innerJoin(repoSubmissions, eq(repoSubmissions.userId, follows.followeeId))
    .innerJoin(repos, eq(repos.id, repoSubmissions.repoId))
    .where(and(eq(follows.followerId, a.userId), notExcluded(repos.id, a.excludeRepoIds)))
    .orderBy(desc(repoSubmissions.createdAt))
    .limit(a.poolSize);
  return rows.map((r) => ({
    repoId: r.id,
    source: "social",
    sourceScore: 0.7,
    reason: "From a builder you follow",
  }));
}

/** Continuation: adjacent to repos engaged during THIS session. */
export async function continuationCandidates(a: PoolArgs): Promise<CandidateInput[]> {
  const since = new Date(Date.now() - 30 * 60_000);
  const recent = await db
    .select({ repoId: events.repoId })
    .from(events)
    .where(
      and(
        a.userId ? eq(events.userId, a.userId) : eq(events.clientId, a.clientId!),
        gte(events.createdAt, since),
        inArray(events.type, ["star", "save", "openGithub", "readme_open", "dwell_long"]),
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(10);
  const ids = [...new Set(recent.map((r) => r.repoId).filter((x): x is number => x != null))];
  if (!ids.length) return [];
  const seeds = await db.select({ topics: repos.topics, categories: repos.categories, language: repos.language }).from(repos).where(inArray(repos.id, ids));
  const keys = [...new Set(seeds.flatMap((s) => [...s.topics.slice(0, 3), ...s.categories]))].slice(0, 10);
  if (!keys.length) return [];
  const rows = await db
    .select(REPO_COLS)
    .from(repos)
    .where(and(eq(repos.archived, false), or(sql`${repos.topics} && ${arrayOf(keys)}`, eq(repos.language, seeds[0]!.language ?? "")), notExcluded(repos.id, [...a.excludeRepoIds, ...ids])))
    .orderBy(desc(repos.qualityScore))
    .limit(a.poolSize);
  return rows.map((r) => ({
    repoId: r.id,
    source: "continuation",
    sourceScore: 0.6,
    reason: "Related to what you're exploring right now",
  }));
}

/** Exposure stats for the anti-rich-get-richer features (per-subject, from events). */
export async function exposureMap(
  userId: number | null,
  clientId: string | null,
): Promise<{ impressions: Record<number, number>; engagement: Record<number, number> }> {
  if (!userId && !clientId) return { impressions: {}, engagement: {} };
  const scope = userId ? eq(events.userId, userId) : eq(events.clientId, clientId!);
  const rows = await db
    .select({ repoId: events.repoId, type: events.type })
    .from(events)
    .where(and(scope, gte(events.createdAt, new Date(Date.now() - 30 * 86400000))))
    .limit(2000);
  const impressions: Record<number, number> = {};
  const engagement: Record<number, number> = {};
  for (const r of rows) {
    if (r.repoId == null) continue;
    if (r.type === "impression") impressions[r.repoId] = (impressions[r.repoId] ?? 0) + 1;
    if (["star", "save", "share", "openGithub", "comment"].includes(r.type))
      engagement[r.repoId] = (engagement[r.repoId] ?? 0) + 1;
  }
  return { impressions, engagement };
}
