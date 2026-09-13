import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { oauthAuthorizeUrl, oauthConfigured } from "@/server/auth";
import { randomToken } from "@/server/crypto";
import { jerr } from "@/server/api";

export async function GET() {
  if (!oauthConfigured()) return jerr(500, "oauth_not_configured");
  const state = randomToken(16);
  const jar = await cookies();
  jar.set("gd_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
  return NextResponse.redirect(oauthAuthorizeUrl(state));
}
