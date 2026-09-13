import { currentUser } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { db } from "@/server/db";
import { follows, notifications, users } from "@/server/db/schema";
import { and, eq } from "drizzle-orm";
import { limited } from "@/server/rate-limit";

/** Toggle follow of an on-platform builder (self-follow guarded). */
export async function POST(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const me = await currentUser();
  if (!me) return jerr(401, "not_connected");
  const rl = await limited(`follow:${me.id}`, 30, 60_000);
  if (rl) return rl;

  const login = (new URL(req.url).searchParams.get("login") || "").toLowerCase();
  if (!/^[a-z0-9-]{1,39}$/.test(login)) return jerr(400, "bad_login");
  const target = (await db.select().from(users).where(eq(users.login, login)).limit(1))[0];
  if (!target) return jerr(404, "not_on_platform");
  if (target.id === me.id) return jerr(400, "cannot_follow_self");

  const existing = (
    await db
      .select()
      .from(follows)
      .where(and(eq(follows.followerId, me.id), eq(follows.followeeId, target.id)))
      .limit(1)
  )[0];

  let following: boolean;
  if (existing) {
    await db.delete(follows).where(and(eq(follows.followerId, me.id), eq(follows.followeeId, target.id)));
    following = false;
  } else {
    await db.insert(follows).values({ followerId: me.id, followeeId: target.id });
    following = true;
    await db
      .insert(notifications)
      .values({ userId: target.id, type: "follow", actorId: me.id, entityType: "user", entityId: me.id })
      .onConflictDoUpdate({
        target: [notifications.userId, notifications.type, notifications.actorId, notifications.entityType, notifications.entityId],
        set: { createdAt: new Date(), readAt: null },
      });
  }
  return Response.json({ ok: true, following });
}
