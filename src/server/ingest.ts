import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "./db";
import { repoSnapshots, repos } from "./db/schema";
import { ghFetch, type GhRepo } from "./github";
import { logger } from "./logger";

/**
 * Corpus ingestion: normalize GitHub repos into our local corpus, derive
 * categories + a conservative quality score, and record snapshots so REAL
 * velocity comes only from our own history (never invented).
 */

// --- categories (provider-agnostic heuristic over topics/language/description) ---

const CATEGORY_RULES: Array<[string, RegExp]> = [
  ["AI", /\b(ai|ml|llm|gpt|transformer|diffusion|neural|machine-learning|deep-learning|rag|embedding)\b/i],
  ["Agents", /\b(agent|agents|autonomous|tool-use|crew|swarm)\b/i],
  ["Frontend", /\b(react|vue|svelte|nextjs|next|css|tailwind|ui|component|frontend|web-components)\b/i],
  ["Web", /\b(web|http|rest|graphql|api|fullstack|ssr)\b/i],
  ["Backend", /\b(backend|server|microservice|grpc|queue|worker)\b/i],
  ["DevTools", /\b(devtools|build|bundler|compiler|linter|formatter|monorepo|ci|dx)\b/i],
  ["CLI", /\b(cli|terminal|shell|command-line|tui)\b/i],
  ["Database", /\b(database|sql|postgres|mysql|sqlite|redis|vector|olap|oltp|kv)\b/i],
  ["Security", /\b(security|auth|oauth|encryption|crypto|vulnerability|pentest|secret)\b/i],
  ["Mobile", /\b(ios|android|mobile|react-native|flutter|swift|kotlin)\b/i],
  ["Game Dev", /\b(game|gamedev|unity|godot|phaser|shader|opengl|vulkan)\b/i],
  ["Data", /\b(data|dataframe|pandas|etl|analytics|visualization|chart)\b/i],
  ["Infrastructure", /\b(kubernetes|docker|terraform|devops|infra|cloud|serverless|proxy|network)\b/i],
  ["Self-hosted", /\b(self-hosted|homed|homelab|pi-hole|nextcloud)\b/i],
  ["Learning", /\b(tutorial|learning|awesome|roadmap|interview|course|cheatsheet|book)\b/i],
  ["Productivity", /\b(productivity|notes|markdown|todo|time|focus)\b/i],
  ["Rust", /\b(rust|cargo|wasm|systems)\b/i],
];

export function deriveCategories(topics: string[], language: string | null, description: string | null): string[] {
  const hay = [...topics, language ?? "", description ?? ""].join(" ").toLowerCase();
  const out = new Set<string>();
  for (const [cat, re] of CATEGORY_RULES) if (re.test(hay)) out.add(cat);
  // language itself is a strong single signal
  if (language === "Rust") out.add("Rust");
  return [...out].slice(0, 4);
}

// --- quality (conservative; never punishes genuinely new repos) ------------------

export function qualityScore(r: {
  description: string | null;
  topics: string[];
  license: string | null;
  stars: number;
  forks: number;
  openIssues: number;
  githubCreatedAt: Date | null;
  githubPushedAt: Date | null;
  archived: boolean;
  isFork: boolean;
  hasReadme: boolean | null;
}): number {
  if (r.archived) return 0.05;
  let s = 0.2;
  if (r.description && r.description.length >= 20) s += 0.15;
  if (r.topics.length >= 2) s += 0.1;
  if (r.license && r.license !== "NOASSERTION") s += 0.1;
  if (r.hasReadme !== false) s += 0.1;
  if (r.githubPushedAt) {
    const days = (Date.now() - r.githubPushedAt.getTime()) / 86400000;
    if (days < 14) s += 0.2;
    else if (days < 90) s += 0.12;
    else if (days < 365) s += 0.04;
  }
  // log-normalized popularity: 1k stars ≈ +0.17, 100k ≈ +0.34
  s += Math.log10(1 + Math.max(0, r.stars)) / 100;
  if (r.isFork) s -= 0.15;
  // spammy shape: huge issues vs stars
  if (r.stars > 20 && r.openIssues > r.stars * 2) s -= 0.1;
  return Math.max(0, Math.min(1, s));
}

// --- upsert ----------------------------------------------------------------------

export type UpsertRepoInput = {
  fullName: string;
  ownerLogin: string;
  ownerAvatar?: string | null;
  name: string;
  description?: string | null;
  language?: string | null;
  topics?: string[];
  stars?: number;
  forks?: number;
  openIssues?: number;
  githubCreatedAt?: Date | null;
  githubPushedAt?: Date | null;
  htmlUrl: string;
  homepage?: string | null;
  license?: string | null;
  isFork?: boolean;
  archived?: boolean;
  defaultBranch?: string | null;
  hasReadme?: boolean | null;
  ingestSource: string;
  seed?: boolean;
  ownerUserId?: number | null;
  takeSnapshot?: boolean;
};

export async function upsertRepo(input: UpsertRepoInput): Promise<number> {
  const categories = deriveCategories(input.topics ?? [], input.language ?? null, input.description ?? null);
  const quality = qualityScore({
    description: input.description ?? null,
    topics: input.topics ?? [],
    license: input.license ?? null,
    stars: input.stars ?? 0,
    forks: input.forks ?? 0,
    openIssues: input.openIssues ?? 0,
    githubCreatedAt: input.githubCreatedAt ?? null,
    githubPushedAt: input.githubPushedAt ?? null,
    archived: input.archived ?? false,
    isFork: input.isFork ?? false,
    hasReadme: input.hasReadme ?? null,
  });
  const row = {
    fullName: input.fullName,
    ownerLogin: input.ownerLogin,
    ownerAvatar: input.ownerAvatar ?? null,
    name: input.name,
    description: input.description ?? null,
    language: input.language ?? null,
    topics: input.topics ?? [],
    categories,
    stars: input.stars ?? 0,
    forks: input.forks ?? 0,
    openIssues: input.openIssues ?? 0,
    githubCreatedAt: input.githubCreatedAt ?? null,
    githubPushedAt: input.githubPushedAt ?? null,
    htmlUrl: input.htmlUrl,
    homepage: input.homepage ?? null,
    license: input.license ?? null,
    isFork: input.isFork ?? false,
    archived: input.archived ?? false,
    defaultBranch: input.defaultBranch ?? null,
    hasReadme: input.hasReadme ?? null,
    qualityScore: quality,
    ingestSource: input.ingestSource,
    seed: input.seed ?? false,
    ownerUserId: input.ownerUserId ?? null,
    lastRefreshedAt: new Date(),
    updatedAt: new Date(),
  };
  const inserted = (
    await db
      .insert(repos)
      .values(row)
      .onConflictDoUpdate({
        target: repos.fullName,
        set: {
          ownerAvatar: row.ownerAvatar,
          description: row.description,
          language: row.language,
          topics: row.topics,
          categories: row.categories,
          stars: row.stars,
          forks: row.forks,
          openIssues: row.openIssues,
          githubCreatedAt: row.githubCreatedAt,
          githubPushedAt: row.githubPushedAt,
          htmlUrl: row.htmlUrl,
          homepage: row.homepage,
          license: row.license,
          archived: row.archived,
          hasReadme: row.hasReadme,
          qualityScore: row.qualityScore,
          lastRefreshedAt: row.lastRefreshedAt,
          updatedAt: row.updatedAt,
          // seed/ownerUserId/ingestSource survive refreshes
        },
      })
      .returning({ id: repos.id })
  )[0];
  const id = inserted!.id;
  if (input.takeSnapshot) await recordSnapshot(id, row.stars, row.forks, row.openIssues);
  return id;
}

export async function recordSnapshot(
  repoId: number,
  stars: number,
  forks: number,
  openIssues: number,
  takenAt?: Date,
): Promise<void> {
  await db.insert(repoSnapshots).values({ repoId, stars, forks, openIssues, ...(takenAt ? { takenAt } : {}) });
}

export async function ghRepoToUpsert(gr: GhRepo, ingestSource: string, seed = false): Promise<UpsertRepoInput> {
  return {
    fullName: gr.full_name,
    ownerLogin: gr.owner.login,
    ownerAvatar: gr.owner.avatar_url,
    name: gr.name,
    description: gr.description,
    language: gr.language,
    topics: gr.topics ?? [],
    stars: gr.stargazers_count,
    forks: gr.forks_count,
    openIssues: gr.open_issues_count,
    githubCreatedAt: new Date(gr.created_at),
    githubPushedAt: new Date(gr.pushed_at),
    htmlUrl: gr.html_url,
    homepage: gr.homepage,
    license: gr.license?.spdx_id ?? null,
    isFork: gr.fork,
    archived: gr.archived,
    defaultBranch: gr.default_branch,
    ingestSource,
    seed,
    takeSnapshot: true,
  };
}

// --- velocity: only from our snapshots ---------------------------------------------

/** Recompute velocity_1h/24h/7d for repos with a recent-enough snapshot history. */
export async function recomputeVelocity(limit = 500): Promise<number> {
  const candidates = await db
    .select({ id: repos.id, stars: repos.stars })
    .from(repos)
    .where(sql`${repos.lastRefreshedAt} IS NOT NULL`)
    .orderBy(desc(repos.lastRefreshedAt))
    .limit(limit);

  const now = Date.now();
  let updated = 0;
  for (const repo of candidates) {
    const snaps = await db
      .select({ stars: repoSnapshots.stars, takenAt: repoSnapshots.takenAt })
      .from(repoSnapshots)
      .where(eq(repoSnapshots.repoId, repo.id))
      .orderBy(desc(repoSnapshots.takenAt))
      .limit(50);
    if (snaps.length < 2) continue;
    const latest = snaps[0]!;
    const at = (hours: number) => snaps.find((s) => now - s.takenAt.getTime() >= hours * 3600_000);
    const s24 = at(24);
    const s7d = at(24 * 7);
    // 1h uses interpolation between the two nearest snapshots; 0 if <2 within 3h
    const recent = snaps.filter((s) => now - s.takenAt.getTime() <= 3 * 3600_000);
    const v1h = recent.length >= 2 ? Math.max(0, (recent[0]!.stars - recent[recent.length - 1]!.stars) / 3) : 0;
    const v24 = s24 ? Math.max(0, (latest.stars - s24.stars) * (24 / ((now - s24.takenAt.getTime()) / 3600_000))) : 0;
    const v7d = s7d ? Math.max(0, latest.stars - s7d.stars) : 0;
    await db
      .update(repos)
      .set({ velocity1h: v1h, velocity24h: v24, velocity7d: v7d, updatedAt: new Date() })
      .where(eq(repos.id, repo.id));
    updated++;
  }
  if (updated) logger.info("velocity recomputed", { updated });
  return updated;
}

// --- scheduled discovery ------------------------------------------------------------

const DISCOVER_QUERIES = [
  `created:>{DATE} stars:>10`,
  `created:>{DATE} stars:10..500 topic:ai`,
  `stars:>100 pushed:>{WEEK} topic:rust`,
  `stars:>100 pushed:>{WEEK} language:typescript`,
  `stars:>100 pushed:>{WEEK} language:python`,
  `topic:cli stars:50..5000 pushed:>{WEEK}`,
  `topic:database stars:50..5000 pushed:>{WEEK}`,
  `topic:developer-tools stars:50..5000 pushed:>{WEEK}`,
];

/** Scheduled corpus discovery. Returns number of repos ingested. */
export async function discoverRepos(): Promise<number> {
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const dayAgo = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  let ingested = 0;
  for (const tpl of DISCOVER_QUERIES) {
    const q = tpl.replace("{DATE}", dayAgo).replace("{WEEK}", weekAgo);
    try {
      const res = await ghFetch<{ items: GhRepo[] }>(
        `/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=25`,
        { ttlMs: 30 * 60_000, attempts: 2 },
      );
      for (const gr of res.items ?? []) {
        await upsertRepo(await ghRepoToUpsert(gr, `discover:${q.slice(0, 40)}`));
        ingested++;
      }
    } catch (e) {
      logger.warn("discover query failed", { q, err: (e as Error).message });
    }
  }
  logger.info("discovery complete", { ingested });
  return ingested;
}

/** Tiered stat refresh: hot repos often, dormant rarely. Returns refreshed count. */
export async function refreshRepoStats(maxCalls = 300): Promise<number> {
  const now = Date.now();
  const hotCutoff = new Date(now - 4 * 3600_000);
  const normalCutoff = new Date(now - 24 * 3600_000);
  const staleCutoff = new Date(now - 7 * 86400000);

  const tiers = await db
    .select()
    .from(repos)
    .where(
      or(
        and(gte(repos.velocity24h, 1), or(isNull(repos.lastRefreshedAt), lt(repos.lastRefreshedAt, hotCutoff))),
        and(gte(repos.stars, 50), or(isNull(repos.lastRefreshedAt), lt(repos.lastRefreshedAt, normalCutoff))),
        and(lt(repos.stars, 50), or(isNull(repos.lastRefreshedAt), lt(repos.lastRefreshedAt, staleCutoff))),
      ),
    )
    .orderBy(desc(repos.velocity24h), desc(repos.stars))
    .limit(maxCalls);

  let done = 0;
  for (const repo of tiers) {
    try {
      const gr = await ghFetch<GhRepo>(`/repos/${repo.fullName}`, { ttlMs: 0, attempts: 2 });
      await upsertRepo({
        fullName: gr.full_name,
        ownerLogin: gr.owner.login,
        ownerAvatar: gr.owner.avatar_url,
        name: gr.name,
        description: gr.description,
        language: gr.language,
        topics: gr.topics ?? repo.topics,
        stars: gr.stargazers_count,
        forks: gr.forks_count,
        openIssues: gr.open_issues_count,
        githubCreatedAt: new Date(gr.created_at),
        githubPushedAt: new Date(gr.pushed_at),
        htmlUrl: gr.html_url,
        homepage: gr.homepage,
        license: gr.license?.spdx_id ?? null,
        isFork: gr.fork,
        archived: gr.archived,
        defaultBranch: gr.default_branch,
        ingestSource: repo.ingestSource ?? "refresh",
        takeSnapshot: true,
      });
      done++;
    } catch (e) {
      logger.warn("refresh failed", { repo: repo.fullName, err: (e as Error).message });
      if ((e as Error).message.includes("403") || (e as Error).message.includes("429")) break; // budget exhausted
    }
  }
  logger.info("refresh complete", { done });
  return done;
}

export async function reposByIds(ids: number[]) {
  if (!ids.length) return [];
  return db.select().from(repos).where(inArray(repos.id, ids));
}
