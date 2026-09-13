import { currentUser } from "@/server/auth";
import { jerr } from "@/server/api";
import { db } from "@/server/db";
import { follows, repoSubmissions, repos, users } from "@/server/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";

/** Builder profile: platform identity + pushes + followers (GitHub data comes from the client's gh call-free cache or is embedded below). */
export async function GET(req: Request) {
  const login = (new URL(req.url).searchParams.get("login") || "").toLowerCase();
  const me = await currentUser();
  const targetLogin = login || me?.login.toLowerCase();
  if (!targetLogin) return jerr(401, "not_connected");
  const user = (await db.select().from(users).where(eq(users.login, targetLogin)).limit(1))[0];
  if (!user) return jerr(404, "not_on_platform");

  const [pushes, followerRows, followingCount, isFollowingRow] = await Promise.all([
    db
      .select({
        fullName: repos.fullName,
        name: repos.name,
        description: repos.description,
        language: repos.language,
        stars: repos.stars,
        topics: repos.topics,
        htmlUrl: repos.htmlUrl,
        submittedAt: repoSubmissions.createdAt,
      })
      .from(repoSubmissions)
      .innerJoin(repos, eq(repos.id, repoSubmissions.repoId))
      .where(eq(repoSubmissions.userId, user.id))
      .orderBy(desc(repoSubmissions.createdAt))
      .limit(30),
    db.select({ n: sql<number>`count(*)::int` }).from(follows).where(eq(follows.followeeId, user.id)),
    db.select({ n: sql<number>`count(*)::int` }).from(follows).where(eq(follows.followerId, user.id)),
    me
      ? db
          .select({ n: sql<number>`count(*)::int` })
          .from(follows)
          .where(and(eq(follows.followerId, me.id), eq(follows.followeeId, user.id)))
      : Promise.resolve([{ n: 0 }]),
  ]);

  return Response.json({
    isSelf: !!me && me.id === user.id,
    profile: {
      login: user.login,
      name: user.name,
      avatar: user.avatar,
      bio: user.bio,
      htmlUrl: user.htmlUrl,
      followers: user.followers,
      publicRepos: user.publicRepos,
    },
    platformFollowers: followerRows[0]?.n ?? 0,
    platformFollowing: followingCount[0]?.n ?? 0,
    isFollowing: (isFollowingRow[0]?.n ?? 0) > 0,
    pushes: pushes.map((p) => ({ ...p, submittedAt: p.submittedAt.toISOString() })),
  });
}
