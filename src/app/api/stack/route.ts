import { currentUser, currentGithubToken } from "@/server/auth";
import { jerr } from "@/server/api";
import { ghFetch, type GhRepo } from "@/server/github";
import { upsertRepo, ghRepoToUpsert } from "@/server/ingest";
import { recordTasteEvents } from "@/server/reco/profiles";
import { db } from "@/server/db";
import { repos } from "@/server/db/schema";
import { inArray } from "drizzle-orm";

/**
 * "Your Stack": language breakdown of the user's real GitHub stars. Doubles as
 * taste bootstrap — the first call after login ingests those repos into our
 * corpus and seeds the long-term taste profile so the feed is personalized
 * immediately (cold start rule: first 10 cards must feel magical).
 */
export async function GET() {
  const token = await currentGithubToken();
  const user = await currentUser();
  if (!token || !user) return jerr(401, "not_connected");
  try {
    const langs: Record<string, number> = {};
    let total = 0;
    let capped = false;
    const starred: GhRepo[] = [];
    for (let page = 1; page <= 3; page++) {
      const batch = await ghFetch<GhRepo[]>(`/user/starred?per_page=100&page=${page}`, { token, ttlMs: 10 * 60_000 });
      if (!Array.isArray(batch) || !batch.length) break;
      total += batch.length;
      starred.push(...batch);
      if (batch.length < 100) break;
      if (page === 3) capped = true;
    }
    for (const r of starred.slice(0, 150)) {
      if (r.language) langs[r.language] = (langs[r.language] ?? 0) + 1;
      await upsertRepo(await ghRepoToUpsert(r, "stack-bootstrap"));
    }
    const languages = Object.entries(langs).sort((a, b) => b[1] - a[1]);

    // seed taste from the ingested repos (one "star"-weight event per repo)
    const fullNames = starred.slice(0, 150).map((r) => r.full_name);
    if (fullNames.length) {
      const rows = await db
        .select({ id: repos.id, language: repos.language, topics: repos.topics, ownerLogin: repos.ownerLogin, categories: repos.categories })
        .from(repos)
        .where(inArray(repos.fullName, fullNames));
      await recordTasteEvents(
        `u:${user.id}`,
        rows.map((r) => ({ type: "star", repo: r })),
      );
    }
    return Response.json({ total, capped, languages });
  } catch {
    return jerr(502, "github_error");
  }
}
