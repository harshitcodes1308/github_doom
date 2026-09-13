import { NextResponse } from "next/server";
import { ghFetch, type GhUser } from "@/server/github";
import {
  createSession,
  oauthExchange,
  storeGithubToken,
  upsertGithubUser,
  verifyOAuthState,
} from "@/server/auth";
import { env } from "@/server/env";
import { logger } from "@/server/logger";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !(await verifyOAuthState(state))) {
    return NextResponse.redirect(`${env.appUrl}/?auth_error=state`);
  }
  try {
    const token = await oauthExchange(code);
    const ghUser = await ghFetch<GhUser>("/user", { token, ttlMs: 0 });
    const userId = await upsertGithubUser(ghUser);
    await storeGithubToken(userId, token);
    await createSession(userId);
    return NextResponse.redirect(`${env.appUrl}/`);
  } catch (e) {
    logger.warn("oauth callback failed", { err: (e as Error).message });
    return NextResponse.redirect(`${env.appUrl}/?auth_error=exchange`);
  }
}
