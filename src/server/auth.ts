import { cookies } from "next/headers";
import { and, eq, gt } from "drizzle-orm";
import { db } from "./db";
import { accounts, sessions, users } from "./db/schema";
import { decryptSecret, encryptSecret, randomToken, safeEqual } from "./crypto";
import { env } from "./env";
import { ghFetch, type GhUser } from "./github";
import { logger } from "./logger";

/**
 * Session model: the cookie carries ONLY an opaque session id (HttpOnly,
 * SameSite=Lax, Secure in prod). The GitHub token lives encrypted in
 * accounts.access_token_enc and never reaches client JS — an upgrade over the
 * legacy encrypted-token cookie (revocable, rotatable, not user-visible even
 * by decrypting their own cookie).
 */
export const SESSION_COOKIE = "gd_session";
const SESSION_TTL_MS = 30 * 24 * 3600_000;

export type SessionUser = {
  id: number;
  githubId: number;
  login: string;
  name: string | null;
  avatar: string | null;
  isAdmin: boolean;
};

export async function currentUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const sid = jar.get(SESSION_COOKIE)?.value;
  if (!sid) return null;
  const rows = await db
    .select({
      id: users.id,
      githubId: users.githubId,
      login: users.login,
      name: users.name,
      avatar: users.avatar,
      isAdmin: users.isAdmin,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sid), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const u = rows[0];
  if (!u) return null;
  return { ...u, isAdmin: u.isAdmin || env.adminLogins.includes(u.login.toLowerCase()) };
}

/** Decrypted GitHub token for the current session; null when logged out. */
export async function currentGithubToken(): Promise<string | null> {
  const user = await currentUser();
  if (!user) return null;
  const acc = (await db.select().from(accounts).where(eq(accounts.userId, user.id)).limit(1))[0];
  if (!acc) return null;
  return decryptSecret(acc.accessTokenEnc);
}

export async function createSession(userId: number): Promise<string> {
  const id = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessions).values({ id, userId, expiresAt });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProd,
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
  return id;
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const sid = jar.get(SESSION_COOKIE)?.value;
  if (sid) await db.delete(sessions).where(eq(sessions.id, sid));
  jar.delete(SESSION_COOKIE);
}

/** Upsert the GitHub identity after a successful OAuth exchange; returns user row id. */
export async function upsertGithubUser(gu: GhUser): Promise<number> {
  const existing = (await db.select().from(users).where(eq(users.githubId, gu.id)).limit(1))[0];
  if (existing) {
    await db
      .update(users)
      .set({
        login: gu.login,
        name: gu.name,
        avatar: gu.avatar_url,
        bio: gu.bio,
        htmlUrl: gu.html_url,
        followers: gu.followers,
        publicRepos: gu.public_repos,
        lastActiveAt: new Date(),
      })
      .where(eq(users.id, existing.id));
    return existing.id;
  }
  const inserted = (
    await db
      .insert(users)
      .values({
        githubId: gu.id,
        login: gu.login,
        name: gu.name,
        avatar: gu.avatar_url,
        bio: gu.bio,
        htmlUrl: gu.html_url,
        followers: gu.followers,
        publicRepos: gu.public_repos,
        isAdmin: env.adminLogins.includes(gu.login.toLowerCase()),
      })
      .returning({ id: users.id })
  )[0];
  return inserted!.id;
}

export async function storeGithubToken(userId: number, token: string): Promise<void> {
  const enc = encryptSecret(token);
  await db
    .insert(accounts)
    .values({ userId, accessTokenEnc: enc })
    .onConflictDoUpdate({
      target: accounts.userId,
      set: { accessTokenEnc: enc, tokenUpdatedAt: new Date() },
    });
}

// --- OAuth flow -----------------------------------------------------------------

export function oauthConfigured(): boolean {
  return Boolean(env.github.clientId && env.github.clientSecret);
}

export function oauthAuthorizeUrl(state: string): string {
  const q = new URLSearchParams({
    client_id: env.github.clientId!,
    redirect_uri: `${env.appUrl}/api/auth/callback`,
    scope: "public_repo",
    state,
  });
  return `https://github.com/login/oauth/authorize?${q}`;
}

export async function oauthExchange(code: string): Promise<string> {
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.github.clientId,
      client_secret: env.github.clientSecret,
      code,
      redirect_uri: `${env.appUrl}/api/auth/callback`,
    }),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
  if (!json.access_token) {
    logger.warn("oauth exchange failed", { reason: json.error_description || "no token" });
    throw new Error(json.error_description || "oauth_exchange_failed");
  }
  return json.access_token;
}

/** Constant-time state cookie check (OAuth CSRF). */
export async function verifyOAuthState(state: string | null): Promise<boolean> {
  if (!state) return false;
  const jar = await cookies();
  const expected = jar.get("gd_oauth_state")?.value;
  if (!expected) return false;
  const ok = safeEqual(state, expected);
  jar.delete("gd_oauth_state");
  return ok;
}
