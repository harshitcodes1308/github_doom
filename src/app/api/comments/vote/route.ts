import { currentUser } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { db } from "@/server/db";
import { commentVotes, comments, notifications } from "@/server/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

/** Toggle an upvote on a comment; notifies the author (collapsed, never self). */
export async function POST(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  const parsed = z.object({ commentId: z.number().int().positive() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jerr(400, "bad_body");
  const commentId = parsed.data.commentId;

  const comment = (await db.select().from(comments).where(eq(comments.id, commentId)).limit(1))[0];
  if (!comment) return jerr(404, "not_found");

  const existing = (
    await db
      .select()
      .from(commentVotes)
      .where(and(eq(commentVotes.commentId, commentId), eq(commentVotes.userId, user.id)))
      .limit(1)
  )[0];

  let voted: boolean;
  if (existing) {
    await db.delete(commentVotes).where(and(eq(commentVotes.commentId, commentId), eq(commentVotes.userId, user.id)));
    voted = false;
  } else {
    await db.insert(commentVotes).values({ commentId, userId: user.id });
    voted = true;
    if (comment.userId !== user.id) {
      await db
        .insert(notifications)
        .values({ userId: comment.userId, type: "comment_upvote", actorId: user.id, entityType: "comment", entityId: commentId })
        .onConflictDoUpdate({
          target: [notifications.userId, notifications.type, notifications.actorId, notifications.entityType, notifications.entityId],
          set: { createdAt: new Date(), readAt: null },
        });
    }
  }
  const count = (await db.execute(sql`SELECT COUNT(*)::int AS n FROM comment_votes WHERE comment_id = ${commentId}`)) as unknown as { rows: Array<{ n: number }> };
  return Response.json({ ok: true, voted, votes: count.rows[0]?.n ?? 0 });
}
