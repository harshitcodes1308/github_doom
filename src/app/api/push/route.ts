import { currentUser, currentGithubToken } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { db } from "@/server/db";
import { events, repoSubmissions, repos } from "@/server/db/schema";
import { and, eq } from "drizzle-orm";
import { ghFetch, validRepoName, type GhRepo } from "@/server/github";
import { upsertRepo, ghRepoToUpsert } from "@/server/ingest";
import { limited } from "@/server/rate-limit";

/** The daily push: submit ONE public repo you own into the discovery pool. */
export async function POST(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const token = await currentGithubToken();
  const user = await currentUser();
  if (!token || !user) return jerr(401, "not_connected");
  const rl = await limited(`push:${user.id}`, 10, 60_000);
  if (rl) return rl;

  const url = new URL(req.url);
  const repo = url.searchParams.get("repo") || "";
  if (!validRepoName(repo)) return jerr(400, "bad_repo");

  // ownership/privacy verified against GitHub every time (never trust the client)
  let gr: GhRepo;
  try {
    gr = await ghFetch<GhRepo>(`/repos/${repo}`, { token, ttlMs: 0, attempts: 2 });
  } catch (e) {
    const status = (e as { status?: number }).status ?? 502;
    if (status === 401) return jerr(401, "reauth");
    if (status === 404) return jerr(404, "repo_not_found");
    return jerr(502, "github_error");
  }
  if (gr.private) return jerr(403, "private_repo");
  if (gr.owner.login.toLowerCase() !== user.login.toLowerCase()) return jerr(403, "not_owner");

  const day = new Date().toISOString().slice(0, 10);
  const repoId = await upsertRepo({ ...(await ghRepoToUpsert(gr, "push")), ownerUserId: user.id });

  try {
    await db.insert(repoSubmissions).values({ userId: user.id, repoId, day });
  } catch {
    return jerr(429, "already_pushed_today");
  }
  await db.insert(events).values({ userId: user.id, repoId, type: "push" });
  return Response.json({ ok: true, repoId });
}

/** GET: has the caller pushed today? (drives the picker's disabled state) */
export async function GET() {
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  const today = new Date().toISOString().slice(0, 10);
  const row = (
    await db
      .select({ id: repoSubmissions.id })
      .from(repoSubmissions)
      .where(and(eq(repoSubmissions.userId, user.id), eq(repoSubmissions.day, today)))
      .limit(1)
  )[0];
  return Response.json({ pushedToday: !!row });
}
