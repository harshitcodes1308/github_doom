import { env } from "./env";

/**
 * Hot cache with TTL. In-memory by design (single dev process / one warm
 * serverless instance); if Upstash REST env is present, writes/reads also go
 * to Redis so state survives cold starts. Values must be JSON-serializable.
 */
type Entry = { value: unknown; expiresAt: number };
const mem = new Map<string, Entry>();

function memGet<T>(key: string): T | undefined {
  const hit = mem.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    mem.delete(key);
    return undefined;
  }
  return hit.value as T;
}

async function redisCommand<T>(command: (string | number)[]): Promise<T | undefined> {
  if (!env.upstash) return undefined;
  try {
    const res = await fetch(env.upstash.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.upstash.token}` },
      body: JSON.stringify(command),
      cache: "no-store",
    });
    if (!res.ok) return undefined;
    const json = (await res.json()) as { result?: T };
    return json.result ?? undefined;
  } catch {
    return undefined; // cache is best-effort by definition
  }
}

export const cache = {
  async get<T>(key: string): Promise<T | undefined> {
    const local = memGet<T>(key);
    if (local !== undefined) return local;
    const remote = await redisCommand<string>(["GET", key]);
    if (remote == null) return undefined;
    try {
      const parsed = JSON.parse(remote) as { value: T; expiresAt: number };
      if (Date.now() > parsed.expiresAt) return undefined;
      mem.set(key, parsed);
      return parsed.value;
    } catch {
      return undefined;
    }
  },

  async set(key: string, value: unknown, ttlMs: number): Promise<void> {
    const entry: Entry = { value, expiresAt: Date.now() + ttlMs };
    mem.set(key, entry);
    if (env.upstash) {
      const ttlSec = Math.max(1, Math.floor(ttlMs / 1000));
      await redisCommand(["SET", key, JSON.stringify(entry), "EX", ttlSec]);
    }
  },

  /** Cache-aside helper: `await cache.swr(key, ttl, fn)`. */
  async swr<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const hit = await this.get<T>(key);
    if (hit !== undefined) return hit;
    const value = await fn();
    await this.set(key, value, ttlMs);
    return value;
  },

  stats() {
    return { keys: mem.size };
  },
};

/** In-flight request deduplication (GitHub API budget). */
const inflight = new Map<string, Promise<unknown>>();
export async function dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
