import { describe, expect, it } from "vitest";
import { deriveCategories, qualityScore } from "@/server/ingest";

describe("deriveCategories", () => {
  it("maps topics+description to multiple categories", () => {
    const cats = deriveCategories(["ai", "llm"], "Python", "Inference engine for large language models");
    expect(cats).toContain("AI");
  });

  it("recognizes CLI tooling", () => {
    const cats = deriveCategories(["terminal", "fuzzy-search"], "Go", "A command-line fuzzy finder");
    expect(cats).toContain("CLI");
  });

  it("caps categories at 4", () => {
    const cats = deriveCategories(["ai", "cli", "database", "security", "game", "web"], "Rust", "everything tool");
    expect(cats.length).toBeLessThanOrEqual(4);
  });
});

describe("qualityScore", () => {
  const base = {
    description: "A well-described repository with real docs",
    topics: ["cli", "rust"],
    license: "MIT",
    stars: 1000,
    forks: 50,
    openIssues: 20,
    githubCreatedAt: new Date(Date.now() - 300 * 86400000),
    githubPushedAt: new Date(Date.now() - 2 * 86400000),
    archived: false,
    isFork: false,
    hasReadme: true,
  };

  it("healthy active repo scores well", () => {
    expect(qualityScore(base)).toBeGreaterThan(0.7);
  });

  it("archived repos score near zero", () => {
    expect(qualityScore({ ...base, archived: true })).toBeLessThan(0.1);
  });

  it("stale repos lose maintenance points but are not zeroed", () => {
    const stale = qualityScore({ ...base, githubPushedAt: new Date(Date.now() - 800 * 86400000) });
    expect(stale).toBeGreaterThan(0.3);
    expect(stale).toBeLessThan(qualityScore(base));
  });

  it("never punishes genuinely new repos just for short history", () => {
    const newborn = qualityScore({
      ...base,
      stars: 12,
      forks: 2,
      githubCreatedAt: new Date(Date.now() - 5 * 86400000),
      githubPushedAt: new Date(Date.now() - 86400000),
    });
    expect(newborn).toBeGreaterThan(0.5);
  });

  it("forks and spammy shapes are penalized", () => {
    expect(qualityScore({ ...base, isFork: true })).toBeLessThan(qualityScore(base));
    expect(qualityScore({ ...base, openIssues: 5000 })).toBeLessThan(qualityScore(base));
  });

  it("stays within 0..1", () => {
    expect(qualityScore({ ...base, stars: 1_000_000 })).toBeLessThanOrEqual(1);
    expect(qualityScore({ ...base, description: null, topics: [], license: null, hasReadme: false })).toBeGreaterThanOrEqual(0);
  });
});
