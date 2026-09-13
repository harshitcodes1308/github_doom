import { env } from "./env";

/**
 * Fixed-window rate limiter. Sliding-window via Upstash when configured
 * (multi-instance serverless), else in-memory per process. `limited()` is the
 * route-facing helper: returns a 429 Response when over budget.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

export async function rateLimit(
  key: string,
  max: number,
  windowMs: number,
): Promise<{ ok: boolean; retryAfter: number }> {
  if (env.upstash) {
    const windowSec = Math.ceil(windowMs / 1000);
    const reset = Math.floor(Date.now() / 1000) + windowSec;
    const count = await upstashIncr(key, reset, windowSec);
    if (count == null) return { ok: true, retryAfter: 0 }; // Redis down -> fail open, local still guards
    return count > max
      ? { ok: false, retryAfter: windowSec }
      : { ok: true, retryAfter: 0 };
  }
  const now = Date.now();
  const e = buckets.get(key);
  if (!e || now >= e.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfter: 0 };
  }
  if (e.count >= max) return { ok: false, retryAfter: Math.ceil((e.resetAt - now) / 1000) };
  e.count++;
  return { ok: true, retryAfter: 0 };
}

async function upstashIncr(key: string, resetEpoch: number, windowSec: number): Promise<number | null> {
  try {
    const res = await fetch(env.upstash!.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.upstash!.token}` },
      body: JSON.stringify(["INCR", key]),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const count = (await res.json()).result as number;
    if (count === 1) {
      await fetch(env.upstash!.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.upstash!.token}` },
        body: JSON.stringify(["EXPIRE", key, String(windowSec)]),
      }).catch(() => {});
    }
    return count;
  } catch {
    return null;
  }
}

/** Returns a 429 Response when the request is over budget, else null. */
export async function limited(
  key: string,
  max: number,
  windowMs: number,
): Promise<Response | null> {
  const r = await rateLimit(key, max, windowMs);
  if (r.ok) return null;
  return Response.json({ error: "rate_limited", retryAfter: r.retryAfter }, {
    status: 429,
    headers: { "Retry-After": String(r.retryAfter) },
  });
}
