import { currentUser } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { db } from "@/server/db";
import { events, repos, userRepoState } from "@/server/db/schema";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

/** Save/unsave (bookmarks). Toggle; records the event for taste learning. */
const bodySchema = z.object({ repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/), saved: z.boolean() });

export async function POST(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jerr(400, "bad_body");
  const { repo, saved } = parsed.data;

  const repoRow = (await db.select({ id: repos.id }).from(repos).where(eq(repos.fullName, repo)).limit(1))[0];
  if (!repoRow) return jerr(404, "repo_not_found");

  if (saved) {
    await db
      .insert(userRepoState)
      .values({ userId: user.id, repoId: repoRow.id, saved: true, savedAt: new Date() })
      .onConflictDoUpdate({
        target: [userRepoState.userId, userRepoState.repoId],
        set: { saved: true, savedAt: new Date() },
      });
  } else {
    await db
      .update(userRepoState)
      .set({ saved: false, savedAt: null })
      .where(and(eq(userRepoState.userId, user.id), eq(userRepoState.repoId, repoRow.id)));
  }
  await db.insert(events).values({
    userId: user.id,
    repoId: repoRow.id,
    type: saved ? "save" : "unsave",
    metadata: { via: "api" },
  });
  return Response.json({ ok: true, saved });
}
