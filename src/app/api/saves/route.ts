import { currentUser } from "@/server/auth";
import { jerr } from "@/server/api";
import { db } from "@/server/db";
import { repos, userRepoState } from "@/server/db/schema";
import { and, desc, eq } from "drizzle-orm";

/** The caller's saved repos (bookmarks), newest first. */
export async function GET() {
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  const rows = await db
    .select({ repo: repos, savedAt: userRepoState.savedAt })
    .from(userRepoState)
    .innerJoin(repos, eq(repos.id, userRepoState.repoId))
    .where(and(eq(userRepoState.userId, user.id), eq(userRepoState.saved, true)))
    .orderBy(desc(userRepoState.savedAt))
    .limit(200);
  return Response.json({
    saves: rows.map((r) => ({
      fullName: r.repo.fullName,
      name: r.repo.name,
      ownerLogin: r.repo.ownerLogin,
      ownerAvatar: r.repo.ownerAvatar,
      description: r.repo.description,
      language: r.repo.language,
      topics: r.repo.topics,
      stars: r.repo.stars,
      htmlUrl: r.repo.htmlUrl,
      savedAt: r.savedAt?.toISOString() ?? null,
    })),
  });
}
