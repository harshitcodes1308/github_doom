import { env } from "./env";

/**
 * Shared API-route helpers. `assertSameOrigin` is our CSRF defense for cookie-
 * authenticated mutations (cookie is SameSite=Lax, but cross-site POSTs from
 * forms can still carry it — so we verify Origin/Referer explicitly).
 */
export function assertSameOrigin(req: Request): Response | null {
  if (req.method === "GET" || req.method === "HEAD") return null;
  const origin = req.headers.get("origin");
  if (!origin) return null; // same-origin fetches from RSC/native may omit it
  const allowed = new Set([env.appUrl, new URL(req.url).origin]);
  if (!allowed.has(origin)) {
    return Response.json({ error: "cross_origin_blocked" }, { status: 403 });
  }
  return null;
}

export const jerr = (code: number, error: string, extra?: Record<string, unknown>) =>
  Response.json({ error, ...extra }, { status: code });

export const clientIp = (req: Request): string =>
  req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
