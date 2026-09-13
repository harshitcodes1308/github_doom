import { currentUser, currentGithubToken } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { ghFetch, validRepoName } from "@/server/github";
import { limited } from "@/server/rate-limit";
import { db } from "@/server/db";
import { repos, userRepoState } from "@/server/db/schema";
import { events } from "@/server/db/schema";
import { eq } from "drizzle-orm";

/**
 * Real GitHub star/unstar (PUT/DELETE /user/starred/{owner}/{repo}).
 * Idempotent against GitHub; GitHub's response is the single source of truth —
 * we only record the platform event + user_repo_state afterward so the
 * recommender learns. Optimistic UI + rollback live client-side.
 */
export async function PUT(req: Request) {
  return mutate(req, "PUT");
}
export async function DELETE(req: Request) {
  return mutate(req, "DELETE");
}

async function mutate(req: Request, method: "PUT" | "DELETE") {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const token = await currentGithubToken();
  const user = await currentUser();
  if (!token || !user) return jerr(401, "not_connected");

  const repo = new URL(req.url).searchParams.get("repo") || "";
  if (!validRepoName(repo)) return jerr(400, "bad_repo");
  const rl = await limited(`star:${user.id}`, 40, 60_000);
  if (rl) return rl;

  try {
    await ghFetch(`/user/starred/${repo}`, { method, token, ttlMs: 0 });
  } catch (e) {
    const status = (e as { status?: number }).status ?? 502;
    if (status === 401) return jerr(401, "reauth");
    if (status === 404) return jerr(404, "repo_not_found");
    return jerr(502, "github_error");
  }

  const starred = method === "PUT";
  const repoRow = (await db.select({ id: repos.id }).from(repos).where(eq(repos.fullName, repo)).limit(1))[0];
  await db.insert(events).values({
    userId: user.id,
    sessionId: req.headers.get("x-session-id")?.slice(0, 80) ?? null,
    repoId: repoRow?.id ?? null,
    type: starred ? "star" : "unstar",
    metadata: { via: "api" },
  });
  if (repoRow) {
    await db
      .insert(userRepoState)
      .values({ userId: user.id, repoId: repoRow.id, starredVia: starred })
      .onConflictDoUpdate({
        target: [userRepoState.userId, userRepoState.repoId],
        set: { starredVia: starred },
      });
  }
  return Response.json({ ok: true, starred });
}

export async function GET(req: Request) {
  // star-state probe for one repo (reconciles optimistic UI)
  const token = await currentGithubToken();
  if (!token) return jerr(401, "not_connected");
  const repo = new URL(req.url).searchParams.get("repo") || "";
  if (!validRepoName(repo)) return jerr(400, "bad_repo");
  try {
    await ghFetch(`/user/starred/${repo}`, { token, ttlMs: 0 });
    return Response.json({ starred: true });
  } catch (e) {
    const status = (e as { status?: number }).status ?? 502;
    if (status === 404) return Response.json({ starred: false });
    return jerr(502, "github_error");
  }
}
