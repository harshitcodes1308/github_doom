import { currentUser } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { db } from "@/server/db";
import { events, repos, userRepoState } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

/** "Not interested" — the strongest negative taste signal + hides the repo. */
const bodySchema = z.object({ repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/) });

export async function POST(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jerr(400, "bad_body");

  const repoRow = (await db.select({ id: repos.id }).from(repos).where(eq(repos.fullName, parsed.data.repo)).limit(1))[0];
  if (!repoRow) return jerr(404, "repo_not_found");

  await db
    .insert(userRepoState)
    .values({ userId: user.id, repoId: repoRow.id, notInterested: true })
    .onConflictDoUpdate({
      target: [userRepoState.userId, userRepoState.repoId],
      set: { notInterested: true },
    });
  await db.insert(events).values({ userId: user.id, repoId: repoRow.id, type: "not_interested" });
  return Response.json({ ok: true });
}
