import { z } from "zod";

/**
 * Environment parsing. Fails loudly on malformed values; refuses to run in
 * production without mandatory secrets (a forgeable session key is worse than
 * a crash). Everything optional degrades gracefully so `npm run dev` works
 * with zero configuration (PGlite DB, in-memory caches, no OAuth).
 */
const raw = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_URL: z.string().url().optional(),
    GITHUB_CLIENT_ID: z.string().optional(),
    GITHUB_CLIENT_SECRET: z.string().optional(),
    SESSION_SECRET: z.string().optional(),
    TOKEN_ENCRYPTION_KEY: z.string().optional(),
    GITHUB_TOKEN: z.string().optional(),
    DATABASE_URL: z.string().optional(),
    DB_DRIVER: z.enum(["auto", "memory"]).default("auto"),
    UPSTASH_REDIS_REST_URL: z.string().optional(),
    UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
    CRON_SECRET: z.string().optional(),
    ADMIN_LOGINS: z.string().optional(),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  })
  .partial({})
  .parse(process.env);

const isProd = raw.NODE_ENV === "production";

export const env = {
  isProd,
  isDev: raw.NODE_ENV === "development",
  appUrl: (raw.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, ""),
  github: {
    clientId: raw.GITHUB_CLIENT_ID?.trim() || undefined,
    clientSecret: raw.GITHUB_CLIENT_SECRET?.trim() || "",
    appToken: raw.GITHUB_TOKEN?.trim() || undefined,
  },
  sessionSecret: raw.SESSION_SECRET || "",
  tokenKey: raw.TOKEN_ENCRYPTION_KEY || raw.SESSION_SECRET || "",
  databaseUrl: raw.DATABASE_URL,
  memoryDb: raw.DB_DRIVER === "memory",
  upstash: raw.UPSTASH_REDIS_REST_URL
    ? { url: raw.UPSTASH_REDIS_REST_URL, token: raw.UPSTASH_REDIS_REST_TOKEN || "" }
    : null,
  cronSecret: raw.CRON_SECRET,
  adminLogins: (raw.ADMIN_LOGINS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  logLevel: raw.LOG_LEVEL,
};

export function assertProdSecrets(): void {
  if (!isProd) return;
  // next build imports route handlers for page-data collection — that's not
  // the runtime; enforcing there would make `next build` require prod secrets.
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const missing: string[] = [];
  if (!env.sessionSecret || env.sessionSecret.length < 32) missing.push("SESSION_SECRET (32+ chars)");
  if (!env.tokenKey || env.tokenKey.length < 32) missing.push("TOKEN_ENCRYPTION_KEY (32+ chars)");
  if (!env.github.clientId || !env.github.clientSecret) missing.push("GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET");
  if (!env.databaseUrl) missing.push("DATABASE_URL");
  if (missing.length) {
    console.error(
      `FATAL: production is missing mandatory configuration:\n  ${missing.join("\n  ")}\n` +
        `Refusing to boot insecurely. See .env.example for every variable.`,
    );
    process.exit(1);
  }
}

if (env.isProd) assertProdSecrets();
if (env.isDev && !env.sessionSecret) {
  // dev-only convenience; sessions are ephemeral and local
  env.sessionSecret = "dev-insecure-session-secret";
  env.tokenKey = env.tokenKey || "dev-insecure-token-key";
}
if (env.isDev && !env.databaseUrl) {
  // PGlite fallback keeps local dev zero-setup
}
