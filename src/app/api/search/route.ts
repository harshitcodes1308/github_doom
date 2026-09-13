import { and, desc, eq, or, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { repos } from "@/server/db/schema";
import { jerr } from "@/server/api";

/** Local-corpus search: full_name / description / topics / language / owner. */
export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") || "").trim().slice(0, 60);
  if (!q) return Response.json({ results: [] });
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const rows = await db
    .select()
    .from(repos)
    .where(
      and(
        eq(repos.archived, false),
        or(
          sql`${repos.fullName} ILIKE ${like}`,
          sql`${repos.description} ILIKE ${like}`,
          sql`EXISTS (SELECT 1 FROM unnest(${repos.topics}) t WHERE t ILIKE ${like})`,
          sql`${repos.language} ILIKE ${like}`,
          sql`${repos.ownerLogin} ILIKE ${like}`,
        ),
      ),
    )
    .orderBy(desc(repos.stars))
    .limit(30);
  return Response.json({
    results: rows.map((r) => ({
      id: r.id,
      fullName: r.fullName,
      ownerLogin: r.ownerLogin,
      ownerAvatar: r.ownerAvatar,
      name: r.name,
      description: r.description,
      language: r.language,
      topics: r.topics,
      stars: r.stars,
      velocity24h: r.velocity24h,
      htmlUrl: r.htmlUrl,
    })),
  });
}
