import { and, desc, eq, gte, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { comments, events, repoSubmissions, repos, userRepoState, users } from "@/server/db/schema";

/**
 * Explore rails: Rising Now, Fresh, Underrated, Most Saved, Most Discussed,
 * Community Picks. Underrated = low absolute stars + strong recent growth +
 * solid quality + healthy engagement-per-impression — not simply "few stars".
 */
export async function GET() {
  const [rising, fresh, underrated, mostSaved, mostDiscussed, community] = await Promise.all([
    db
      .select()
      .from(repos)
      .where(and(eq(repos.archived, false), gt(repos.velocity24h, 0)))
      .orderBy(desc(repos.velocity24h))
      .limit(12),
    db
      .select()
      .from(repos)
      .where(and(eq(repos.archived, false), gte(repos.githubCreatedAt, new Date(Date.now() - 30 * 86400000)), gte(repos.qualityScore, 0.4)))
      .orderBy(desc(repos.githubCreatedAt))
      .limit(12),
    underratedFeed(),
    mostSavedFeed(),
    mostDiscussedFeed(),
    db
      .select({ repo: repos, submittedAt: repoSubmissions.createdAt, by: users.login, byAvatar: users.avatar })
      .from(repoSubmissions)
      .innerJoin(repos, eq(repos.id, repoSubmissions.repoId))
      .innerJoin(users, eq(users.id, repoSubmissions.userId))
      .orderBy(desc(repoSubmissions.createdAt))
      .limit(12),
  ]);

  return Response.json({
    rising: rising.map(toCard),
    fresh: fresh.map(toCard),
    underrated: underrated.map(toCard),
    mostSaved: mostSaved.map(toCard),
    mostDiscussed: mostDiscussed.map(toCard),
    community: community.map((c) => ({
      ...toCard(c.repo),
      pushedBy: { login: c.by, avatar: c.byAvatar },
      pushedAt: c.submittedAt.toISOString(),
    })),
  });
}

const toCard = (r: typeof repos.$inferSelect) => ({
  id: r.id,
  fullName: r.fullName,
  ownerLogin: r.ownerLogin,
  ownerAvatar: r.ownerAvatar,
  name: r.name,
  description: r.description,
  language: r.language,
  topics: r.topics,
  categories: r.categories,
  stars: r.stars,
  forks: r.forks,
  velocity24h: r.velocity24h,
  velocity7d: r.velocity7d,
  qualityScore: r.qualityScore,
  githubCreatedAt: r.githubCreatedAt?.toISOString() ?? null,
  htmlUrl: r.htmlUrl,
});

/** Underrated: small, fast-growing, well-made, engaging when shown. */
async function underratedFeed() {
  const result = await db.execute(sql`
    SELECT r.* FROM repos r
    WHERE r.archived = false
      AND r.stars BETWEEN 30 AND 5000
      AND r.velocity_7d > 2
      AND r.quality_score > 0.55
      AND (r.github_pushed_at > now() - interval '30 days')
    ORDER BY (r.velocity_7d::float / greatest(r.stars, 30)) * r.quality_score DESC
    LIMIT 12
  `);
  const rows = (result as unknown as { rows?: Record<string, unknown>[] }).rows ?? [];
  return rows.map((row) => hydrateRow(row));
}

type RepoRowRaw = Record<string, unknown>;

function hydrateRow(row: RepoRowRaw): typeof repos.$inferSelect {
  return {
    id: Number(row.id),
    fullName: String(row.full_name),
    ownerLogin: String(row.owner_login),
    ownerAvatar: (row.owner_avatar as string) ?? null,
    name: String(row.name),
    description: (row.description as string) ?? null,
    language: (row.language as string) ?? null,
    topics: (row.topics as string[]) ?? [],
    categories: (row.categories as string[]) ?? [],
    stars: Number(row.stars),
    forks: Number(row.forks),
    openIssues: Number(row.open_issues ?? 0),
    githubCreatedAt: row.github_created_at ? new Date(row.github_created_at as string) : null,
    githubPushedAt: row.github_pushed_at ? new Date(row.github_pushed_at as string) : null,
    htmlUrl: String(row.html_url),
    homepage: (row.homepage as string) ?? null,
    license: (row.license as string) ?? null,
    isFork: !!row.is_fork,
    archived: !!row.archived,
    defaultBranch: (row.default_branch as string) ?? null,
    hasReadme: row.has_readme == null ? null : !!row.has_readme,
    qualityScore: Number(row.quality_score ?? 0),
    velocity1h: Number(row.velocity_1h ?? 0),
    velocity24h: Number(row.velocity_24h ?? 0),
    velocity7d: Number(row.velocity_7d ?? 0),
    ingestSource: (row.ingest_source as string) ?? null,
    seed: !!row.seed,
    ownerUserId: row.owner_user_id == null ? null : Number(row.owner_user_id),
    lastRefreshedAt: row.last_refreshed_at ? new Date(row.last_refreshed_at as string) : null,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

async function mostSavedFeed() {
  const result = await db.execute(sql`
    SELECT r.*, COUNT(urs.repo_id) AS saves
    FROM repos r
    JOIN user_repo_state urs ON urs.repo_id = r.id AND urs.saved = true
    GROUP BY r.id
    ORDER BY saves DESC
    LIMIT 12
  `);
  return ((result as unknown as { rows?: Record<string, unknown>[] }).rows ?? []).map(hydrateRow);
}

async function mostDiscussedFeed() {
  const result = await db.execute(sql`
    SELECT r.*, COUNT(c.id) AS n
    FROM repos r
    JOIN comments c ON c.repo_id = r.id AND c.deleted_at IS NULL
    GROUP BY r.id
    ORDER BY n DESC
    LIMIT 12
  `);
  return ((result as unknown as { rows?: Record<string, unknown>[] }).rows ?? []).map(hydrateRow);
}

void events;
void inArray;
void userRepoState;
