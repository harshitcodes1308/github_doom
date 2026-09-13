/**
 * One-time migration: import the legacy SQLite community data (legacy/reposcroll.db)
 * into the new Postgres schema. Users are matched by github_id; their daily pushes
 * become repo_submissions (repos are re-ingested from the stored card snapshots).
 *
 *   npm run import-legacy   (env: LEGACY_DB=legacy/reposcroll.db, DATABASE_URL)
 */
import "dotenv/config";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/server/db/migrate";
import { upsertRepo } from "../src/server/ingest";
import { db } from "../src/server/db";
import { repoSubmissions, users } from "../src/server/db/schema";
import { eq } from "drizzle-orm";
import { logger } from "../src/server/logger";

type LegacyCard = {
  full_name: string;
  name: string;
  owner: string;
  avatar?: string;
  description?: string | null;
  language?: string | null;
  stars?: number;
  forks?: number;
  topics?: string[];
};

async function main() {
  const path = process.env.LEGACY_DB || "legacy/reposcroll.db";
  const legacy = new DatabaseSync(path);
  await runMigrations();

  const rows = legacy
    .prepare(
      `SELECT s.id, s.user_id, s.full_name, s.created_at, s.repo_json,
              u.github_id, u.login, u.name, u.avatar
       FROM submissions s JOIN users u ON u.github_id = s.user_id`,
    )
    .all() as Array<{
    id: number;
    user_id: number;
    full_name: string;
    created_at: number;
    repo_json: string;
    github_id: number;
    login: string;
    name: string | null;
    avatar: string | null;
  }>;

  let importedUsers = 0;
  let importedPushes = 0;
  let skipped = 0;

  for (const row of rows) {
    // upsert the user identity
    const existing = (await db.select().from(users).where(eq(users.githubId, row.github_id)).limit(1))[0];
    let userId: number;
    if (existing) {
      userId = existing.id;
    } else {
      const inserted = (
        await db
          .insert(users)
          .values({
            githubId: row.github_id,
            login: row.login,
            name: row.name,
            avatar: row.avatar,
            htmlUrl: `https://github.com/${row.login}`,
          })
          .onConflictDoNothing()
          .returning({ id: users.id })
      )[0];
      if (!inserted) {
        skipped++;
        continue;
      }
      userId = inserted.id;
      importedUsers++;
    }

    // re-ingest the repo from the card snapshot
    let card: LegacyCard;
    try {
      card = JSON.parse(row.repo_json) as LegacyCard;
    } catch {
      skipped++;
      continue;
    }
    const repoId = await upsertRepo({
      fullName: card.full_name,
      ownerLogin: card.owner,
      ownerAvatar: card.avatar ?? null,
      name: card.name,
      description: card.description ?? null,
      language: card.language ?? null,
      topics: card.topics ?? [],
      stars: card.stars ?? 0,
      forks: card.forks ?? 0,
      htmlUrl: `https://github.com/${card.full_name}`,
      ingestSource: "legacy-import",
      ownerUserId: userId,
      takeSnapshot: true,
    });

    const day = new Date(row.created_at).toISOString().slice(0, 10);
    const already = (
      await db.select({ id: repoSubmissions.id }).from(repoSubmissions).where(eq(repoSubmissions.repoId, repoId)).limit(1)
    )[0];
    if (!already) {
      await db.insert(repoSubmissions).values({ userId, repoId, day, createdAt: new Date(row.created_at) }).onConflictDoNothing();
      importedPushes++;
    }
  }

  logger.info("legacy import complete", { importedUsers, importedPushes, skipped, totalRows: rows.length });
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
