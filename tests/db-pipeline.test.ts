import { beforeAll, afterAll, describe, expect, it } from "vitest";

/**
 * Integration: the full persistence + feed pipeline on an in-memory PGlite
 * (embedded Postgres, real SQL). No network, no GitHub.
 */
process.env.DB_DRIVER = "memory";
process.env.NODE_ENV = "test";

let upsertRepo: typeof import("@/server/ingest").upsertRepo;
let recomputeVelocity: typeof import("@/server/ingest").recomputeVelocity;
let recordSnapshot: typeof import("@/server/ingest").recordSnapshot;
let buildFeed: typeof import("@/server/reco/feed").buildFeed;
let ingestEventBatch: typeof import("@/server/events").ingestEventBatch;
let seedCorpus: typeof import("@/server/seed-data").seedCorpus;
let runMigrations: typeof import("@/server/db/migrate").runMigrations;
let db: import("@/server/db").Db;

beforeAll(async () => {
  ({ upsertRepo, recomputeVelocity, recordSnapshot } = await import("@/server/ingest"));
  ({ buildFeed } = await import("@/server/reco/feed"));
  ({ ingestEventBatch } = await import("@/server/events"));
  ({ seedCorpus } = await import("@/server/seed-data"));
  ({ runMigrations } = await import("@/server/db/migrate"));
  const dbmod = await import("@/server/db");
  db = dbmod.db;
  await runMigrations();
});

afterAll(async () => {
  const { getPglite } = await import("@/server/db");
  await getPglite()?.close();
});

describe("corpus + velocity", () => {
  it("upserts repos idempotently by full_name", async () => {
    const args = {
      fullName: "test/one",
      ownerLogin: "test",
      name: "one",
      description: "first",
      language: "Rust",
      topics: ["cli"],
      htmlUrl: "https://github.com/test/one",
      ingestSource: "test",
      stars: 10,
      forks: 1,
      openIssues: 0,
      takeSnapshot: true,
    };
    const id1 = await upsertRepo(args);
    const id2 = await upsertRepo({ ...args, stars: 20, description: "updated" });
    expect(id1).toBe(id2);
    const { repos } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const row = (await db.select().from(repos).where(eq(repos.fullName, "test/one")).limit(1))[0]!;
    expect(row.stars).toBe(20);
    expect(row.description).toBe("updated");
  });

  it("derives velocity ONLY from recorded snapshots", async () => {
    const id = await upsertRepo({
      fullName: "test/velocity",
      ownerLogin: "test",
      name: "velocity",
      language: "Go",
      topics: [],
      htmlUrl: "https://github.com/test/velocity",
      ingestSource: "test",
      stars: 100,
      forks: 5,
      openIssues: 1,
      takeSnapshot: true,
    });
    await recordSnapshot(id, 40, 2, 0, new Date(Date.now() - 30 * 3600_000));
    await recomputeVelocity(10);
    const { repos } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const row = (await db.select().from(repos).where(eq(repos.id, id)).limit(1))[0]!;
    expect(row.velocity24h).toBeGreaterThan(0); // 100-40 over ~30h ≈ 48/day
    expect(row.velocity24h).toBeLessThan(100);
  });
});

describe("feed pipeline", () => {
  it("serves a cold-start feed from the seed corpus with cursor pagination", async () => {
    await seedCorpus();
    const page1 = await buildFeed({ userId: null, clientId: "itest-client", sessionId: "itest-sess", tab: "foryou", cursor: 0 });
    expect(page1.items.length).toBeGreaterThan(3);
    expect(page1.fallback).toBe(false);
    expect(page1.modelVersion).toBe("v1");
    expect(page1.nextCursor).not.toBeNull();
    expect(page1.items[0]!.repo.htmlUrl).toMatch(/^https:\/\/github\.com\//);

    const page2 = await buildFeed({ userId: null, clientId: "itest-client", sessionId: "itest-sess", tab: "foryou", cursor: page1.nextCursor! });
    const names1 = new Set(page1.items.map((i) => i.repo.fullName));
    for (const item of page2.items) expect(names1.has(item.repo.fullName)).toBe(false); // no duplicates across pages
  });

  it("learns within the session: Rust stars tilt the next request", async () => {
    const client = "itest-adapt";
    // find a Rust seed repo
    const { repos } = await import("@/server/db/schema");
    const { eq, like } = await import("drizzle-orm");
    const rustRepos = await db.select().from(repos).where(eq(repos.language, "Rust")).limit(3);
    expect(rustRepos.length).toBeGreaterThan(0);

    await ingestEventBatch(
      { userId: null, clientId: client },
      "itest-adapt-sess",
      {
        sessionId: "itest-adapt-sess",
        events: rustRepos.map((r) => ({ type: "star" as const, repoFullName: r.fullName, feedType: "foryou", position: 0 })),
      },
    );
    const feed = await buildFeed({ userId: null, clientId: client, sessionId: "itest-adapt-sess", tab: "foryou", cursor: 0 });
    // the just-starred repos are excluded from taste candidates? No — anonymous
    // exclusion only tracks not_interested; but ranked without re-showing them is fine.
    // What we assert: the session vector now carries Rust affinity (session profile effect)
    // → topic candidates source appears with Rust reasons.
    const reasons = feed.items.map((i) => i.reason).join(" | ");
    const sources = new Set(feed.items.map((i) => i.source));
    expect(sources.has("topic") || reasons.toLowerCase().includes("rust")).toBe(true);
    void like;
  });
});

describe("taste profile persistence", () => {
  it("stores and reloads the long-term vector by subject", async () => {
    const { recordTasteEvents } = await import("@/server/reco/profiles");
    await recordTasteEvents("u:itest-1", [
      { type: "star", repo: { language: "Rust", topics: ["cli"], ownerLogin: "sharkdp", categories: ["CLI"] } },
    ]);
    const { tasteProfiles } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const row = (await db.select().from(tasteProfiles).where(eq(tasteProfiles.subject, "u:itest-1")).limit(1))[0]!;
    expect(row.vector.language.Rust).toBeGreaterThan(0);
    expect(row.vector.topic.cli).toBeGreaterThan(0);
  });
});
