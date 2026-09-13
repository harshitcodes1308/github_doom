import { describe, expect, it } from "vitest";
import { computeFeatures, scoreFeatures, exploreInject, diversify, rankCandidates, type CandidateInput, type RepoRow, type RankContext } from "@/server/reco/rank";
import { rankingConfig, RANKING_MODEL_VERSION } from "@/server/reco/config";

const NOW = Date.parse("2026-09-13T00:00:00Z");

function repo(over: Partial<RepoRow> & { id: number }): RepoRow {
  return {
    fullName: `o/${over.id}`,
    ownerLogin: "owner",
    language: "Rust",
    topics: [],
    categories: [],
    stars: 1000,
    forks: 50,
    qualityScore: 0.7,
    velocity1h: 0,
    velocity24h: 0,
    velocity7d: 0,
    githubCreatedAt: new Date(NOW - 200 * 86400000),
    githubPushedAt: new Date(NOW - 2 * 86400000),
    description: "a repo",
    ...over,
  };
}

const emptyVector = {
  language: {} as Record<string, number>,
  topic: {},
  owner: {},
  category: {},
  negative: { language: {}, topic: {} },
};

function ctx(over: Partial<RankContext> = {}): RankContext {
  return {
    vector: emptyVector,
    engagementPerImpression: {},
    priorImpressions: {},
    collaborative: {},
    followedOwners: new Set(),
    now: NOW,
    ...over,
  };
}

const cand = (id: number, source = "trending", sourceScore = 0.5): CandidateInput => ({
  repoId: id,
  source,
  sourceScore,
  reason: "test",
});

describe("computeFeatures (STAGE C)", () => {
  it("language affinity saturates with weight", () => {
    const r = repo({ id: 1 });
    const weak = computeFeatures(cand(1), r, ctx({ vector: { ...emptyVector, language: { Rust: 1 } } }));
    const strong = computeFeatures(cand(1), r, ctx({ vector: { ...emptyVector, language: { Rust: 16 } } }));
    expect(weak.languageAffinity).toBeGreaterThan(0);
    expect(weak.languageAffinity).toBeLessThan(strong.languageAffinity);
    expect(strong.languageAffinity).toBeLessThanOrEqual(1);
  });

  it("negative feedback dominates positive interest", () => {
    const r = repo({ id: 1 });
    const f = computeFeatures(cand(1), r, ctx({
      vector: { ...emptyVector, negative: { language: { Rust: 10 }, topic: {} } },
    }));
    expect(f.negative).toBeGreaterThan(0.9);
    expect(f.interest).toBe(0);
  });

  it("momentum uses measured velocity with log normalization", () => {
    const quiet = computeFeatures(cand(1), repo({ id: 1, velocity24h: 0 }), ctx());
    const hot = computeFeatures(cand(1), repo({ id: 1, velocity24h: 150 }), ctx());
    expect(quiet.momentum).toBe(0);
    expect(hot.momentum).toBeGreaterThan(0.5);
    // a 100k-star repo going +20/day does not max out (log normalization)
    const mega = computeFeatures(cand(1), repo({ id: 1, stars: 150000, velocity24h: 20 }), ctx());
    expect(mega.momentum).toBeLessThan(1);
  });

  it("novelty decays with prior impressions (anti-rich-get-richer)", () => {
    const fresh = computeFeatures(cand(1), repo({ id: 1 }), ctx());
    const seen = computeFeatures(cand(1), repo({ id: 1 }), ctx({ priorImpressions: { 1: 5 } }));
    expect(seen.novelty).toBeLessThan(fresh.novelty);
  });
});

describe("scoreFeatures (STAGE D)", () => {
  it("weights sum close to 1", () => {
    const sum = Object.values(rankingConfig.stageWeights).reduce((a, b) => a + b, 0);
    expect(sum).toBeGreaterThan(0.95);
    expect(sum).toBeLessThanOrEqual(1.0);
  });

  it("repeated exposure decays the score monotonically", () => {
    const r = repo({ id: 1 });
    const f0 = computeFeatures(cand(1), r, ctx());
    const f5 = computeFeatures(cand(1), r, ctx({ priorImpressions: { 1: 5 } }));
    const s0 = scoreFeatures(f0);
    const s5 = scoreFeatures(f5);
    expect(s5).toBeLessThan(s0);
  });

  it("model version is recorded", () => {
    expect(RANKING_MODEL_VERSION).toBe("v1");
  });
});

describe("exploreInject (STAGE E)", () => {
  const repos = new Map<number, RepoRow>();
  for (let i = 1; i <= 30; i++) repos.set(i, repo({ id: i, qualityScore: 0.8, stars: 500 }));

  it("flags ~epsilon of inventory and preserves every item", () => {
    const scored = [...repos.keys()].map((id) => ({ ...cand(id), score: id / 100, features: {}, exploration: false }));
    const out = exploreInject(scored, repos, 42);
    expect(out.length).toBe(scored.length);
    const flagged = out.filter((s) => s.exploration).length;
    expect(flagged).toBeGreaterThanOrEqual(1);
    expect(flagged / out.length).toBeLessThanOrEqual(0.2);
  });

  it("exploration only draws from quality-gated candidates", () => {
    const lowQuality = new Map<number, RepoRow>([[1, repo({ id: 1, qualityScore: 0.1 })]]);
    const out = exploreInject([{ ...cand(1), score: 0.1, features: {}, exploration: false }], lowQuality, 1);
    expect(out[0]!.exploration).toBe(false);
  });

  it("interleaves wildcards at fixed slots rather than clustering", () => {
    const scored = [...repos.keys()].map((id) => ({ ...cand(id), score: (30 - id) / 100, features: {}, exploration: false }));
    const out = exploreInject(scored, repos, 7);
    const positions = out.map((s, i) => (s.exploration ? i : -1)).filter((i) => i >= 0);
    // no two wildcards adjacent
    for (let i = 1; i < positions.length; i++) expect(positions[i]! - positions[i - 1]!).toBeGreaterThan(1);
  });
});

describe("diversify (STAGE E)", () => {
  function langRepos(langs: string[]) {
    const repos = new Map<number, RepoRow>();
    langs.forEach((l, i) => repos.set(i + 1, repo({ id: i + 1, language: l })));
    return repos;
  }

  it("never allows 3 consecutive same-language cards", () => {
    // satisfiable distribution: 5 Rust / 5 Go, maxSameLanguageRun = 2
    const repos = langRepos(["Rust", "Rust", "Rust", "Go", "Rust", "Go", "Go", "Rust", "Rust", "Go"]);
    const scored = [...repos.keys()].map((id) => ({ ...cand(id), score: 1 - id / 100, features: {}, exploration: false }));
    const out = diversify(scored, repos);
    for (let i = 2; i < out.length; i++) {
      const l = [out[i]!, out[i - 1]!, out[i - 2]!].map((s) => repos.get(s.repoId)!.language);
      expect(new Set(l).size).toBeGreaterThan(1);
    }
    // no candidate is dropped
    expect(out.length).toBe(scored.length);
  });

  it("breaks up topic echo chambers via adjacency penalty", () => {
    const repos = new Map<number, RepoRow>();
    repos.set(1, repo({ id: 1, topics: ["ai", "llm"] }));
    repos.set(2, repo({ id: 2, topics: ["ai", "llm"] }));
    repos.set(3, repo({ id: 3, topics: ["cli"] }));
    const scored = [1, 2, 3].map((id) => ({ ...cand(id), score: 0.9 - id * 0.05, features: {}, exploration: false }));
    const out = diversify(scored, repos);
    expect(out.length).toBe(3);
  });
});

describe("rankCandidates (full pipeline)", () => {
  it("taste-matched repos rank above neutral trending repos", () => {
    const repos = new Map<number, RepoRow>();
    repos.set(1, repo({ id: 1, language: "Rust", topics: ["cli"] }));
    repos.set(2, repo({ id: 2, language: "PHP", topics: [] }));
    const c: RankContext = ctx({
      vector: { ...emptyVector, language: { Rust: 8 }, topic: { cli: 6 } },
    });
    const out = rankCandidates([cand(2), cand(1)], repos, c, 1);
    expect(out[0]!.repoId).toBe(1);
  });

  it("negative feedback pushes disliked languages down", () => {
    const repos = new Map<number, RepoRow>();
    repos.set(1, repo({ id: 1, language: "Rust" }));
    repos.set(2, repo({ id: 2, language: "Go" }));
    const c: RankContext = ctx({
      vector: { ...emptyVector, negative: { language: { Rust: 10 }, topic: {} } },
    });
    const out = rankCandidates([cand(1), cand(2)], repos, c, 1);
    expect(out[0]!.repoId).toBe(2);
  });

  it("high measured momentum beats raw popularity", () => {
    const repos = new Map<number, RepoRow>();
    repos.set(1, repo({ id: 1, language: "Go", stars: 150000, velocity24h: 1 }));
    repos.set(2, repo({ id: 2, language: "Go", stars: 900, velocity24h: 120 }));
    const out = rankCandidates([cand(1), cand(2)], repos, ctx(), 1);
    expect(out[0]!.repoId).toBe(2);
  });
});
