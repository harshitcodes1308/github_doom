import { currentUser } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { db } from "@/server/db";
import { notifications, repos, users } from "@/server/db/schema";
import { and, desc, eq, isNull } from "drizzle-orm";

/** Notification list + unread count; POST marks all read. */
export async function GET() {
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      createdAt: notifications.createdAt,
      read: notifications.readAt,
      entityType: notifications.entityType,
      entityId: notifications.entityId,
      actor: { login: users.login, avatar: users.avatar, name: users.name },
      repoFullName: repos.fullName,
    })
    .from(notifications)
    .innerJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(repos, eq(repos.id, notifications.entityId))
    .where(eq(notifications.userId, user.id))
    .orderBy(desc(notifications.createdAt))
    .limit(40);
  const unread = rows.filter((r) => !r.read).length;
  return Response.json({
    notifications: rows.map((r) => ({ ...r, read: !!r.read, createdAt: r.createdAt.toISOString() })),
    unread,
  });
}

export async function POST(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return jerr(401, "not_connected");
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, user.id), isNull(notifications.readAt)));
  return Response.json({ ok: true });
}
