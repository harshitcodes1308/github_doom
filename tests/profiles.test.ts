import { describe, expect, it } from "vitest";
import { EMPTY_VECTOR, applyEventToVector, affinity, blendVectors, negativeAffinity, type RepoFacts } from "@/server/reco/profiles";

const rustFacts: RepoFacts = { language: "Rust", topics: ["cli", "search"], ownerLogin: "sharkdp", categories: ["CLI"] };
const reactFacts: RepoFacts = { language: "TypeScript", topics: ["react"], ownerLogin: "facebook", categories: ["Frontend"] };

describe("applyEventToVector", () => {
  it("star adds language/topic/owner/category weight", () => {
    const v = EMPTY_VECTOR();
    applyEventToVector(v, { type: "star", repo: rustFacts });
    expect(v.language.Rust).toBeGreaterThan(0);
    expect(v.topic.cli).toBeGreaterThan(0);
    expect(v.owner.sharkdp).toBeGreaterThan(0);
    expect(v.category.CLI).toBeGreaterThan(0);
  });

  it("star outweighs README open which outweighs impression", () => {
    const a = EMPTY_VECTOR();
    applyEventToVector(a, { type: "star", repo: rustFacts });
    const b = EMPTY_VECTOR();
    applyEventToVector(b, { type: "readme_open", repo: rustFacts });
    const c = EMPTY_VECTOR();
    applyEventToVector(c, { type: "impression", repo: rustFacts });
    expect(a.language.Rust!).toBeGreaterThan(b.language.Rust!);
    expect(b.language.Rust!).toBeGreaterThan(c.language.Rust!);
  });

  it("not_interested lands in the negative vector, never the positive", () => {
    const v = EMPTY_VECTOR();
    applyEventToVector(v, { type: "not_interested", repo: reactFacts });
    expect(v.negative.language.TypeScript).toBeGreaterThan(0);
    expect(v.language.TypeScript).toBeUndefined();
  });

  it("unstar penalizes the language and topics", () => {
    const v = EMPTY_VECTOR();
    applyEventToVector(v, { type: "unstar", repo: rustFacts });
    expect(v.negative.language.Rust).toBeGreaterThan(0);
    expect(v.negative.topic.cli).toBeGreaterThan(0);
  });

  it("ignores events without repo facts", () => {
    const v = EMPTY_VECTOR();
    applyEventToVector(v, { type: "star", repo: null });
    expect(Object.keys(v.language)).toHaveLength(0);
  });
});

describe("blendVectors (session adaptation math)", () => {
  it("session weight is low for incoherent browsing", () => {
    const longTerm = EMPTY_VECTOR();
    longTerm.language.TypeScript = 20;
    const session = EMPTY_VECTOR();
    session.language.TypeScript = 1;
    session.language.Go = 1;
    session.language.Rust = 1;
    const { sessionWeight } = blendVectors(longTerm, session, 3);
    expect(sessionWeight).toBeLessThanOrEqual(0.3);
  });

  it("session weight rises when recent activity is coherent", () => {
    const longTerm = EMPTY_VECTOR();
    const session = EMPTY_VECTOR();
    session.language.Rust = 3;
    session.language.Rust = 9;
    session.topic.cli = 6;
    const { sessionWeight } = blendVectors(longTerm, session, 10);
    expect(sessionWeight).toBeGreaterThan(0.4);
  });

  it("blended vector tilts toward the session's dominant language", () => {
    const longTerm = EMPTY_VECTOR();
    longTerm.language.TypeScript = 10;
    const session = EMPTY_VECTOR();
    session.language.Rust = 6;
    const { vector } = blendVectors(longTerm, session, 10);
    // session contribution scaled up 2x: 6 * w * 2 must beat half of TS's 10
    expect(affinity(vector.language, "Rust")).toBeGreaterThan(0.3);
  });
});

describe("affinity", () => {
  it("is 0 for missing/zero keys and saturates for large weights", () => {
    expect(affinity({}, "Rust")).toBe(0);
    expect(affinity({ Rust: 0 }, "Rust")).toBe(0);
    expect(affinity({ Rust: 100 }, "Rust")).toBeLessThan(1);
    expect(affinity({ Rust: 100 }, "Rust")).toBeGreaterThan(0.95);
  });

  it("negativeAffinity caps at 1", () => {
    expect(negativeAffinity({ Rust: 100 }, ["Rust"])).toBe(1);
    expect(negativeAffinity({ Rust: 1 }, ["Rust"])).toBeLessThan(0.5);
  });
});
