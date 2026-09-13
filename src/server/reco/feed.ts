import { and, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db } from "../db";
import { recommendationRequests, repos, userRepoState } from "../db/schema";
import { loadBlendedProfile } from "./profiles";
import { generateCandidates, exposureMap } from "./candidates";
import { rankCandidates, type CandidateInput, type RepoRow, type ScoredCandidate } from "./rank";
import { RANKING_MODEL_VERSION, rankingConfig } from "./config";
import { hashUnit } from "../crypto";
import { logger } from "../logger";

/**
 * The feed pipeline (ULTRA_ARCHITECTURE §5). Cursor pagination: the whole
 * ranked candidate list is persisted on the request row; `cursor` = offset into
 * it. Prevents duplicates across pages and keeps page 2+ instant (no rerank).
 */

export type FeedTab = "foryou" | "rising" | "fresh" | "following";

export type FeedItem = {
  repo: RepoRow & { commentCount: number };
  position: number;
  source: string;
  reason: string;
  score: number;
  exploration: boolean;
  features: Record<string, number>;
};

export type FeedResult = {
  requestId: string;
  items: FeedItem[];
  nextCursor: number | null;
  modelVersion: string;
  sessionWeight: number;
  fallback: boolean;
};

const PAGE_SIZE = 10;
const CANDIDATE_POOL = 120;
const REQUEST_TTL_MS = 30 * 60_000;

export async function buildFeed(opts: {
  userId: number | null;
  clientId: string | null;
  sessionId: string | null;
  tab: FeedTab;
  cursor: number;
}): Promise<FeedResult> {
  const subject = opts.userId ? `u:${opts.userId}` : `c:${opts.clientId ?? "anon"}`;
  const requestId = randomUUID();

  // cursor > 0 → resume a persisted ranked list
  if (opts.cursor > 0) {
    const resumed = await resumeFeed(subject, opts.cursor);
    if (resumed) return resumed;
  }

  const seen = await seenRepoIds(opts.userId, opts.clientId);
  let candidates: CandidateInput[] = [];
  try {
    candidates = await generateCandidates({
      subject,
      userId: opts.userId,
      clientId: opts.clientId,
      excludeRepoIds: seen,
      poolSize: CANDIDATE_POOL,
    });
  } catch (e) {
    logger.error("candidate generation failed", { err: (e as Error).message, subject });
  }

  const repoIds = candidates.map((c) => c.repoId);
  const repoRows = repoIds.length ? await db.select().from(repos).where(inArray(repos.id, repoIds)) : [];
  const repoMap = new Map<number, RepoRow>(repoRows.map((r) => [r.id, r as RepoRow]));

  // tab-specific reordering of pools (foryou = full recommender; others = curated sorts)
  if (opts.tab === "rising") candidates.sort((a, b) => (repoMap.get(b.repoId)?.velocity24h ?? 0) - (repoMap.get(a.repoId)?.velocity24h ?? 0));
  if (opts.tab === "fresh") candidates.sort((a, b) => (repoMap.get(b.repoId)?.githubCreatedAt?.getTime() ?? 0) - (repoMap.get(a.repoId)?.githubCreatedAt?.getTime() ?? 0));

  const profile = await loadBlendedProfile(subject, opts.sessionId);
  const { impressions, engagement } = await exposureMap(opts.userId, opts.clientId);
  let followedOwners = new Set<string>();
  if (opts.userId) {
    const result = await db.execute(
      sql`SELECT DISTINCT r.owner_login AS login FROM follows f JOIN repos r ON r.owner_user_id = f.followee_id WHERE f.follower_id = ${opts.userId}`,
    );
    const rows = (result as unknown as { rows?: Array<{ login: string }> }).rows ?? [];
    followedOwners = new Set(rows.map((r) => r.login));
  }

  const seed = Math.floor(hashUnit(subject, requestId) * 0xffffffff);
  let ranked: ScoredCandidate[] = [];
  try {
    ranked = rankCandidates(
      candidates,
      repoMap,
      {
        vector: profile.vector,
        engagementPerImpression: engagement,
        priorImpressions: impressions,
        collaborative: {},
        followedOwners,
        now: Date.now(),
      },
      seed,
    );
  } catch (e) {
    logger.error("ranking failed", { err: (e as Error).message });
  }

  // persist the full ranked list so cursors resume without recomputation
  const stored = ranked.map((s) => ({
    repoId: s.repoId,
    score: round3(s.score),
    source: s.source,
    reason: s.reason,
    exploration: s.exploration,
    features: mapMap(s.features, round3),
  }));
  await db.insert(recommendationRequests).values({
    id: requestId,
    subject,
    feedType: opts.tab,
    modelVersion: RANKING_MODEL_VERSION,
    experiment: null,
    candidates: stored,
    returnedCount: Math.min(PAGE_SIZE, stored.length),
    expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
  });

  const items = await hydrate(stored.slice(opts.cursor, opts.cursor + PAGE_SIZE), requestId, opts.cursor);
  return {
    requestId,
    items,
    nextCursor: opts.cursor + PAGE_SIZE < stored.length ? opts.cursor + PAGE_SIZE : null,
    modelVersion: RANKING_MODEL_VERSION,
    sessionWeight: profile.sessionWeight,
    fallback: ranked.length === 0,
  };
}

async function resumeFeed(subject: string, cursor: number): Promise<FeedResult | null> {
  const row = (
    await db
      .select()
      .from(recommendationRequests)
      .where(eq(recommendationRequests.subject, subject))
      .limit(20)
  ).filter((r) => r.expiresAt.getTime() > Date.now())[0];
  if (!row || cursor >= row.candidates.length) return null;
  const items = await hydrate(row.candidates.slice(cursor, cursor + PAGE_SIZE), row.id, cursor);
  return {
    requestId: row.id,
    items,
    nextCursor: cursor + PAGE_SIZE < row.candidates.length ? cursor + PAGE_SIZE : null,
    modelVersion: row.modelVersion,
    sessionWeight: 0,
    fallback: false,
  };
}

async function seenRepoIds(userId: number | null, clientId: string | null): Promise<number[]> {
  const out = new Set<number>();
  if (userId) {
    const rows = await db
      .select({ repoId: userRepoState.repoId, notInterested: userRepoState.notInterested })
      .from(userRepoState)
      .where(eq(userRepoState.userId, userId));
    for (const r of rows) if (r.notInterested) out.add(r.repoId);
  }
  void clientId; // anonymous seen-tracking handled via events exposure decay
  return [...out];
}

async function hydrate(
  stored: Array<{ repoId: number; score: number; source: string; reason: string; exploration: boolean; features: Record<string, number> }>,
  requestId: string,
  baseCursor: number,
): Promise<FeedItem[]> {
  void requestId;
  if (!stored.length) return [];
  const repoIds = stored.map((s) => s.repoId);
  const rows = await db.select().from(repos).where(inArray(repos.id, repoIds));
  const counts = await db.execute(
    sql`SELECT repo_id, COUNT(*)::int AS n FROM comments WHERE repo_id IN (${sql.join(repoIds.map((id) => sql`${id}`), sql`, `)}) AND deleted_at IS NULL GROUP BY repo_id`,
  );
  const commentCount = new Map<number, number>();
  for (const r of (counts as unknown as { rows?: Array<{ repo_id: number; n: number }> }).rows ?? []) {
    commentCount.set(Number(r.repo_id), Number(r.n));
  }
  const map = new Map(rows.map((r) => [r.id, r]));
  const out: FeedItem[] = [];
  for (let i = 0; i < stored.length; i++) {
    const s = stored[i]!;
    const repo = map.get(s.repoId);
    if (!repo) continue;
    out.push({
      repo: { ...repo, commentCount: commentCount.get(s.repoId) ?? 0 },
      position: baseCursor + i,
      source: s.source,
      reason: s.reason,
      score: s.score,
      exploration: s.exploration,
      features: s.features,
    });
  }
  return out;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const mapMap = (m: Record<string, number>, f: (x: number) => number) =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, f(v)]));
