import { currentUser } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { db } from "@/server/db";
import { commentVotes, comments, notifications, repos, users } from "@/server/db/schema";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { limited } from "@/server/rate-limit";

/** Repo discussions: threaded, votable, Top/New sorting. Lightweight by design. */

type CommentNode = {
  id: number;
  body: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  votes: number;
  voted: boolean;
  isOp: boolean;
  isMaintainer: boolean;
  user: { login: string; avatar: string | null; name: string | null };
  parentId: number | null;
  replies: CommentNode[];
};

export async function GET(req: Request) {
  const url = new URL(req.url);
  const repo = url.searchParams.get("repo") || "";
  const sort = url.searchParams.get("sort") === "new" ? "new" : "top";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return jerr(400, "bad_repo");
  const repoRow = (await db.select({ id: repos.id, ownerLogin: repos.ownerLogin }).from(repos).where(eq(repos.fullName, repo)).limit(1))[0];
  if (!repoRow) return jerr(404, "repo_not_found");

  const viewer = await currentUser();
  const rows = await db
    .select({
      id: comments.id,
      parentId: comments.parentId,
      body: comments.body,
      createdAt: comments.createdAt,
      editedAt: comments.editedAt,
      deletedAt: comments.deletedAt,
      userId: comments.userId,
      login: users.login,
      avatar: users.avatar,
      name: users.name,
      votes: sql<number>`(SELECT COUNT(*)::int FROM comment_votes cv WHERE cv.comment_id = ${comments.id})`,
      voted: viewer ? sql<boolean>`EXISTS (SELECT 1 FROM comment_votes cv WHERE cv.comment_id = ${comments.id} AND cv.user_id = ${viewer.id})` : sql<boolean>`false`,
    })
    .from(comments)
    .innerJoin(users, eq(users.id, comments.userId))
    .where(and(eq(comments.repoId, repoRow.id), isNull(comments.deletedAt)))
    .orderBy(sort === "new" ? desc(comments.createdAt) : desc(sql`(SELECT COUNT(*) FROM comment_votes cv WHERE cv.comment_id = ${comments.id})`), desc(comments.createdAt))
    .limit(200);

  const byId = new Map<number, CommentNode>();
  const roots: CommentNode[] = [];
  for (const r of rows) {
    byId.set(r.id, {
      id: r.id,
      body: r.deletedAt ? "[deleted]" : r.body,
      createdAt: r.createdAt.toISOString(),
      editedAt: r.editedAt ? r.editedAt.toISOString() : null,
      deleted: !!r.deletedAt,
      votes: Number(r.votes),
      voted: !!r.voted,
      isOp: r.login === repoRow.ownerLogin,
      isMaintainer: r.login === repoRow.ownerLogin,
      user: { login: r.login, avatar: r.avatar, name: r.name },
      parentId: r.parentId,
      replies: [],
    });
  }
  for (const node of byId.values()) {
    if (node.parentId && byId.has(node.parentId)) byId.get(node.parentId)!.replies.push(node);
    else roots.push(node);
  }
  return Response.json({ comments: roots, count: rows.length });
}

const postSchema = z.object({
  repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  body: z.string().min(1).max(1000),
  parentId: z.number().int().positive().optional(),
});

const SPAM_PATTERNS = /(https?:\/\/\S+){3,}|\b(casino|crypto[- ]?giveaway|free [- ]?followers)\b/i;

export async function POST(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jerr(400, "bad_body");
  const { repo, body, parentId } = parsed.data;

  const rl = await limited(`comment:${user.id}`, 10, 60_000);
  if (rl) return rl;
  if (SPAM_PATTERNS.test(body)) return jerr(422, "flagged_as_spam");

  const repoRow = (await db.select({ id: repos.id }).from(repos).where(eq(repos.fullName, repo)).limit(1))[0];
  if (!repoRow) return jerr(404, "repo_not_found");

  let parentAuthorId: number | null = null;
  if (parentId) {
    const parent = (await db.select({ userId: comments.userId, repoId: comments.repoId }).from(comments).where(eq(comments.id, parentId)).limit(1))[0];
    if (!parent || parent.repoId !== repoRow.id) return jerr(400, "bad_parent");
    parentAuthorId = parent.userId;
  }

  const inserted = (
    await db.insert(comments).values({ repoId: repoRow.id, userId: user.id, parentId: parentId ?? null, body }).returning({ id: comments.id })
  )[0];
  if (parentAuthorId && parentAuthorId !== user.id) {
    await db
      .insert(notifications)
      .values({ userId: parentAuthorId, type: "comment_reply", actorId: user.id, entityType: "comment", entityId: inserted!.id })
      .onConflictDoNothing();
  }
  return Response.json({ ok: true, id: inserted!.id });
}

export async function PATCH(req: Request) {
  // edit own comment
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  const parsed = z.object({ id: z.number().int().positive(), body: z.string().min(1).max(1000) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jerr(400, "bad_body");
  const existing = (await db.select().from(comments).where(eq(comments.id, parsed.data.id)).limit(1))[0];
  if (!existing || existing.userId !== user.id) return jerr(403, "not_yours");
  await db.update(comments).set({ body: parsed.data.body, editedAt: new Date() }).where(eq(comments.id, parsed.data.id));
  return Response.json({ ok: true });
}

export async function DELETE(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return jerr(400, "bad_id");
  const existing = (await db.select().from(comments).where(eq(comments.id, id)).limit(1))[0];
  if (!existing) return jerr(404, "not_found");
  if (existing.userId !== user.id && !user.isAdmin) return jerr(403, "not_yours");
  await db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, id));
  return Response.json({ ok: true });
}

void asc;
