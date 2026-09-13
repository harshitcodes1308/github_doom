import nodeCrypto from "node:crypto";
import { cache, dedupe } from "./cache";
import { logger } from "./logger";
import { env } from "./env";

/**
 * THE single gateway to api.github.com. Every GitHub call in the codebase goes
 * through ghFetch so the API budget is treated as one shared resource:
 *  - in-flight dedupe (cache.ts) so N concurrent requests cost 1
 *  - response cache with per-endpoint TTL + ETag revalidation
 *  - rate-limit tracking from x-ratelimit-* headers (surfaced on /api/health)
 *  - exponential backoff on 5xx/429, honoring Retry-After and resets
 *  - circuit breaker: after consecutive hard failures, fail fast for a cooloff
 * The token is never logged and never part of any cache key.
 */

const API = "https://api.github.com";
const UA = "github-doom";
const VERSION = "2022-11-28";

export class GhError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterSec?: number,
  ) {
    super(message);
    this.name = "GhError";
  }
}

type Cached<T> = { body: T; etag?: string };

const rateState = new Map<string, { remaining: number; reset: number; limit: number }>();
const breaker = { failures: 0, openUntil: 0 };

function tokenKey(token?: string): string {
  return token ? nodeCrypto.createHash("sha256").update(token).digest("hex").slice(0, 12) : "anon";
}

export function ghRateStatus() {
  const out: Record<string, { remaining: number; reset: number; limit: number }> = {};
  for (const [k, v] of rateState) out[k] = v;
  return { identities: out, breakerOpen: Date.now() < breaker.openUntil };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type GhOptions = {
  method?: "GET" | "PUT" | "DELETE" | "POST";
  token?: string;
  accept?: string;
  /** response-cache TTL; 0 disables caching (mutations) */
  ttlMs?: number;
  /** max attempts including the first */
  attempts?: number;
};

export async function ghFetch<T = unknown>(path: string, opts: GhOptions = {}): Promise<T> {
  const { method = "GET", token, accept = "application/vnd.github+json", ttlMs = 60_000, attempts = 3 } = opts;
  const url = path.startsWith("http") ? path : `${API}${path}`;
  if (!path.startsWith("http") && !/^\/[A-Za-z0-9_./@%+-]*$/.test(path)) {
    throw new GhError(400, `blocked malformed github path: ${path.slice(0, 60)}`);
  }
  if (Date.now() < breaker.openUntil) throw new GhError(503, "github circuit open");

  const cacheable = method === "GET" && ttlMs > 0;
  const key = `gh:${tokenKey(token)}:${method}:${url}:${accept}`;

  return dedupe(key, async () => {
    if (cacheable) {
      const hit = await cache.get<Cached<T>>(key);
      if (hit) return hit.body;
    }

    let etag: string | undefined;
    if (cacheable) {
      const cond = await cache.get<Cached<T>>(`${key}:cond`);
      if (cond?.etag) etag = cond.etag;
    }

    for (let attempt = 1; attempt <= attempts; attempt++) {
      const headers: Record<string, string> = {
        Accept: accept,
        "User-Agent": UA,
        "X-GitHub-Api-Version": VERSION,
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (etag) headers["If-None-Match"] = etag;

      let res: Response;
      try {
        res = await fetch(url, { method, headers, cache: "no-store" });
      } catch (e) {
        if (attempt === attempts) {
          tripBreaker();
          throw new GhError(503, `github network: ${(e as Error).message}`);
        }
        await sleep(300 * 2 ** (attempt - 1));
        continue;
      }

      trackRate(tokenKey(token), res.headers);

      if (res.status === 304 && etag) {
        const cond = await cache.get<Cached<T>>(`${key}:cond`);
        if (cond) return cond.body;
      }

      if (res.status === 429 || res.status >= 500) {
        const retryAfter = parseRetry(res.headers);
        if (attempt === attempts) {
          if (res.status === 429 || res.status === 503) tripBreaker();
          throw new GhError(res.status, `github ${res.status} (rate/secondary limit)`, retryAfter);
        }
        await sleep(Math.max(retryAfter ?? 0, 1) * 1000);
        continue;
      }

      if (res.status === 403) {
        // secondary rate limits often arrive as 403 with a Retry-After
        const retryAfter = parseRetry(res.headers);
        const remaining = Number(res.headers.get("x-ratelimit-remaining") ?? "1");
        if (retryAfter && attempt < attempts) {
          await sleep(Math.min(retryAfter, 30) * 1000);
          continue;
        }
        throw new GhError(403, remaining === 0 ? "github primary rate limit exhausted" : "github 403", retryAfter);
      }

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new GhError(res.status, `github ${res.status}: ${body.slice(0, 140)}`);
      }

      breaker.failures = 0;

      if (res.status === 204) return undefined as T;

      const newEtag = res.headers.get("etag") ?? undefined;
      if (cacheable) {
        if (newEtag) {
          const body = (await res.json()) as T;
          const entry: Cached<T> = { body, etag: newEtag };
          await cache.set(key, entry, ttlMs);
          await cache.set(`${key}:cond`, entry, Math.max(ttlMs, 24 * 3600_000));
          return body;
        }
        const body = (await res.json()) as T;
        await cache.set(key, { body }, ttlMs);
        return body;
      }
      return (await res.json()) as T;
    }
    throw new GhError(500, "github: unreachable");
  });
}

function tripBreaker() {
  breaker.failures++;
  if (breaker.failures >= 4) {
    breaker.openUntil = Date.now() + 30_000;
    breaker.failures = 0;
    logger.warn("github circuit breaker opened", { cooloffMs: 30_000 });
  }
}

function parseRetry(h: Headers): number | undefined {
  const ra = Number(h.get("retry-after") ?? "");
  if (Number.isFinite(ra) && ra > 0) return ra;
  const reset = Number(h.get("x-ratelimit-reset") ?? "");
  if (Number.isFinite(reset) && reset > 0) return Math.max(1, Math.ceil(reset - Date.now() / 1000));
  return undefined;
}

function trackRate(identity: string, h: Headers) {
  const remaining = Number(h.get("x-ratelimit-remaining") ?? "");
  const limit = Number(h.get("x-ratelimit-limit") ?? "");
  const reset = Number(h.get("x-ratelimit-reset") ?? "");
  if (Number.isFinite(remaining)) {
    rateState.set(identity, {
      remaining,
      limit: Number.isFinite(limit) ? limit : 0,
      reset: Number.isFinite(reset) ? reset : 0,
    });
  }
}
export function appToken(): string | undefined {
  return env.github.appToken;
}

/**
 * Text-mode fetch for endpoints that return non-JSON (README HTML). Shares the
 * same rate-limit tracking/backoff but its own cache namespace.
 */
export async function ghFetchText(path: string, opts: GhOptions = {}): Promise<string> {
  const { token, accept = "application/vnd.github.html+json", ttlMs = 6 * 3600_000, attempts = 2 } = opts;
  if (!/^\/[A-Za-z0-9_./@%+-]*$/.test(path)) throw new GhError(400, "blocked malformed github path");
  const key = `ghtext:${tokenKey(token)}:${path}:${accept}`;
  return dedupe(key, async () => {
    if (ttlMs > 0) {
      const hit = await cache.get<string>(key);
      if (hit != null) return hit;
    }
    const headers: Record<string, string> = { Accept: accept, "User-Agent": UA, "X-GitHub-Api-Version": VERSION };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${API}${path}`, { headers, cache: "no-store" });
    trackRate(tokenKey(token), res.headers);
    if (!res.ok) throw new GhError(res.status, `github ${res.status}`);
    const text = await res.text();
    if (ttlMs > 0) await cache.set(key, text, ttlMs);
    return text;
  });
}

// --- typed helpers used across the app ------------------------------------------

export type GhRepo = {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string; avatar_url: string; id: number };
  description: string | null;
  language: string | null;
  topics?: string[];
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  created_at: string;
  pushed_at: string;
  html_url: string;
  homepage: string | null;
  license: { spdx_id: string } | null;
  fork: boolean;
  archived: boolean;
  default_branch: string;
  private: boolean;
};

export type GhUser = {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string;
  bio: string | null;
  html_url: string;
  followers: number;
  public_repos: number;
};

/** owner/repo guard — blocks traversal/SSRF into the GitHub URL (ported from legacy). */
export const validRepoName = (s: string) => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s);

export async function ghGetRepo(fullName: string, token?: string): Promise<GhRepo> {
  return ghFetch<GRepo>(`/repos/${fullName}`, { token, ttlMs: 5 * 60_000 });
}
type GRepo = GhRepo;
