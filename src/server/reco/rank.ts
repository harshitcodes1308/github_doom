import { rankingConfig, RANKING_MODEL_VERSION } from "./config";
import { affinity, negativeAffinity, type RepoFacts } from "./profiles";

/**
 * THE ranker — pure functions over plain data. No DB, no clock (now is
 * injected), no network. Unit-tested directly; feed.ts wires DB rows in.
 *
 * Pipeline stages implemented here:
 *   C — computeFeatures(candidate, repo, ctx) → normalized 0..1 features
 *   D — scoreFeatures(features, cfg) → weighted blend + penalties
 *   E — exploreInject() quality-gated epsilon exploration,
 *       diversify() MMR-style rerank with hard constraints
 */

export type CandidateInput = {
  repoId: number;
  source: string; // taste | topic | collaborative | social | trending | rising | fresh | community | continuation | serendipity
  sourceScore: number;
  reason: string;
};

export type RepoRow = RepoFacts & {
  id: number;
  stars: number;
  forks: number;
  qualityScore: number;
  velocity1h: number;
  velocity24h: number;
  velocity7d: number;
  githubCreatedAt: Date | null;
  githubPushedAt: Date | null;
  description: string | null;
  fullName: string;
};

export type RankContext = {
  vector: { language: Record<string, number>; topic: Record<string, number>; owner: Record<string, number>; category: Record<string, number>; negative: { language: Record<string, number>; topic: Record<string, number> } };
  /** per-repo platform engagement: engagement per impression (Bayesian-smoothed) */
  engagementPerImpression: Record<number, number>;
  /** prior exposure count for this subject */
  priorImpressions: Record<number, number>;
  /** collaborative score candidate→0..1 (from co-like matrix) */
  collaborative: Record<number, number>;
  /** followed-builder logins */
  followedOwners: Set<string>;
  now: number;
};

export type ScoredCandidate = CandidateInput & {
  score: number;
  features: Record<string, number>;
  exploration: boolean;
};

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const logNorm = (x: number, ceiling: number) => clamp01(Math.log10(1 + Math.max(0, x)) / Math.log10(1 + ceiling));

// --- STAGE C: features -------------------------------------------------------------

export function computeFeatures(c: CandidateInput, repo: RepoRow, ctx: RankContext): Record<string, number> {
  const v = ctx.vector;
  const negTopics = repo.topics;
  const negLangs = [repo.language].filter((l): l is string => !!l);

  const languageAffinity = affinity(v.language, repo.language);
  let topicAffinity = 0;
  for (const t of repo.topics) topicAffinity = Math.max(topicAffinity, affinity(v.topic, t));
  const categoryAffinity = repo.categories.reduce((m, cat) => Math.max(m, affinity(v.category, cat)), 0);
  const ownerAffinity = affinity(v.owner, repo.ownerLogin);
  const interest = Math.max(languageAffinity * 0.8, topicAffinity, categoryAffinity * 0.7, ownerAffinity * 0.6);

  // negative feedback: language-level weighs more than any single topic
  const negative = Math.max(
    negativeAffinity(v.negative.language, negLangs),
    negativeAffinity(v.negative.topic, negTopics) * 0.7,
  );

  // momentum: OUR measured velocity (log-normalized), plus small acceleration bonus
  const momentum = clamp01(
    logNorm(repo.velocity24h, 200) * 0.8 + logNorm(repo.velocity7d, 800) * 0.2 + logNorm(repo.velocity1h, 30) * 0.2,
  );

  const collaborative = clamp01(ctx.collaborative[repo.id] ?? 0);

  const social = ctx.followedOwners.has(repo.ownerLogin) ? 1 : 0;

  const ageDays = repo.githubCreatedAt ? (ctx.now - repo.githubCreatedAt.getTime()) / 86400000 : 9999;
  const freshness = clamp01(Math.exp(-ageDays / rankingConfig.freshness.halfLifeDays));

  const quality = clamp01(repo.qualityScore);
  const popularity = logNorm(repo.stars, 200_000);

  // engagement-per-impression on our platform (0 when no exposure yet)
  const platformEngagement = clamp01(ctx.engagementPerImpression[repo.id] ?? 0);

  // novelty: small-but-real repos we haven't hammered the user with
  const impressions = ctx.priorImpressions[repo.id] ?? 0;
  const novelty = clamp01(1 - logNorm(repo.stars, 50_000) * 0.7 - impressions * rankingConfig.penalties.repeatedImpressions);

  return {
    languageAffinity,
    topicAffinity,
    categoryAffinity,
    ownerAffinity,
    interest,
    negative,
    momentum,
    collaborative,
    social,
    quality,
    freshness,
    popularity,
    platformEngagement,
    novelty,
    sourceScore: clamp01(c.sourceScore),
    priorImpressions: impressions,
  };
}

// --- STAGE D: score -----------------------------------------------------------------

export function scoreFeatures(f: Record<string, number>): number {
  const w = rankingConfig.stageWeights;
  let score =
    w.interest * f.interest! +
    w.momentum * f.momentum! +
    w.collaborative * f.collaborative! +
    w.quality * f.quality! +
    w.social * f.social! +
    w.freshness * f.freshness! +
    w.novelty * f.novelty! +
    w.exploration * f.sourceScore! * 0.5; // source strength feeds the exploration term

  score -= f.negative! * 1.2; // negative feedback directly subtracts
  // repeated exposure decay: each prior impression erodes ~12%
  score *= Math.pow(1 - rankingConfig.penalties.repeatedImpressions, f.priorImpressions ?? 0);
  return score;
}

// --- STAGE E: exploration + diversity ------------------------------------------------

/**
 * Quality-gated epsilon exploration: ~epsilon of the feed inventory gets
 * wildcard slots, filled from the bottom 60% of the score distribution that
 * still clears quality/star gates. Skipped entirely for tiny pools (no room to
 * diversify), never flags the top 10% (the interest model owns the head), and
 * re-inserts wildcards at EVENLY SPACED slots of the incoming order — never
 * adjacent, never clustered at the tail.
 */
export function exploreInject(
  ranked: ScoredCandidate[],
  repos: Map<number, RepoRow>,
  seed: number,
): ScoredCandidate[] {
  if (ranked.length < 12) return ranked;
  const { epsilon, minQuality, minStars } = rankingConfig.exploration;
  const eligible = ranked.filter((s) => {
    const repo = repos.get(s.repoId);
    return repo && repo.qualityScore >= minQuality && repo.stars >= minStars;
  });
  // the interest model owns the head: never demote the top 10% into wildcards
  const headCount = Math.max(1, Math.ceil(eligible.length * 0.1));
  const head = new Set(eligible.slice(0, headCount).map((s) => s.repoId));
  const pool = eligible.filter((s) => !head.has(s.repoId));

  const exploreCount = Math.min(
    Math.floor(ranked.length / 3), // never more wildcards than organic cards
    Math.max(1, Math.round(ranked.length * epsilon)),
  );
  const rng = mulberry32(seed);
  const sortedAsc = [...pool].sort((a, b) => a.score - b.score);
  const bottom = sortedAsc.slice(0, Math.max(1, Math.ceil(sortedAsc.length * 0.6)));
  const chosen: ScoredCandidate[] = [];
  const chosenIds = new Set<number>();
  while (chosen.length < exploreCount && bottom.length) {
    const c = bottom.splice(Math.floor(rng() * bottom.length), 1)[0]!;
    if (chosenIds.has(c.repoId)) continue;
    chosenIds.add(c.repoId);
    c.exploration = true;
    if (!c.reason || c.reason.startsWith("Popular")) c.reason = "Wildcard pick to widen your horizon";
    chosen.push(c);
  }
  if (!chosen.length) return ranked;

  // evenly spaced slots across the full list (gap ≥ 2 guaranteed by count < total/3)
  const total = ranked.length;
  const slots = new Map<number, ScoredCandidate>();
  chosen.forEach((c, i) => {
    const pos = Math.min(total - 1, Math.max(1, Math.round(((i + 1) * total) / (chosen.length + 1))));
    slots.set(pos, c);
  });
  const out: ScoredCandidate[] = [];
  let oi = 0;
  for (let pos = 0; pos < total; pos++) {
    const wildcard = slots.get(pos);
    if (wildcard) out.push(wildcard);
    else {
      // skip organic cards already consumed into a wildcard slot
      while (oi < ranked.length && chosenIds.has(ranked[oi]!.repoId)) oi++;
      if (oi < ranked.length) out.push(ranked[oi++]!);
    }
  }
  return out;
}

/** MMR-style greedy rerank with hard constraints. Returns ordered candidates. */
export function diversify(scored: ScoredCandidate[], repos: Map<number, RepoRow>): ScoredCandidate[] {
  const cfg = rankingConfig.diversity;
  const sorted = [...scored].sort((a, b) => b.score - a.score);
  const out: ScoredCandidate[] = [];
  const langRun = new Map<string, number>(); // consecutive run per language
  const ownerWindow: string[] = [];
  const sourceRun = new Map<string, number>();
  const used = new Set<number>();

  for (const c of sorted) {
    if (used.has(c.repoId)) continue;
    const repo = repos.get(c.repoId);
    if (!repo) continue;
    // hard constraints: skip until constraints relax (they always do by construction
    // of the greedy scan — a blocked candidate is reconsidered on later passes)
    const lang = repo.language ?? "?";
    if ((langRun.get(lang) ?? 0) >= cfg.maxSameLanguageRun) continue;
    if (ownerWindow.filter((o) => o === repo.ownerLogin).length >= cfg.maxOwnerInWindow) continue;
    if ((sourceRun.get(c.source) ?? 0) >= cfg.maxSameSourceRun) continue;

    // soft MMR penalty vs the immediately preceding card
    const prev = out[out.length - 1];
    let adj = 0;
    if (prev) {
      const prevRepo = repos.get(prev.repoId);
      if (prevRepo) {
        if (prevRepo.language === repo.language) adj += cfg.adjacencyPenalty;
        const sharedTopics = prevRepo.topics.filter((t) => repo.topics.includes(t)).length;
        adj += sharedTopics * cfg.adjacencyPenalty * 0.5;
      }
    }
    used.add(c.repoId);
    c.score = Math.max(0, c.score - adj);
    out.push(c);
    langRun.set(lang, (langRun.get(lang) ?? 0) + 1);
    for (const [k] of langRun) if (k !== lang) langRun.set(k, 0);
    ownerWindow.push(repo.ownerLogin);
    if (ownerWindow.length > 10) ownerWindow.shift();
    sourceRun.set(c.source, (sourceRun.get(c.source) ?? 0) + 1);
    for (const [k] of sourceRun) if (k !== c.source) sourceRun.set(k, 0);
  }
  // leftovers hit a hard constraint in the first pass — insert each at the
  // first position that keeps the constraints intact (never blindly append,
  // which could pile same-language cards at the tail). Language runs are the
  // hard invariant; owner/source caps are best-effort (satisfiable insertion
  // preferred, but never at the cost of the language run).
  for (const c of sorted) {
    if (used.has(c.repoId)) continue;
    const repo = repos.get(c.repoId);
    if (!repo) continue;
    const at = (i: number) => (out[i] ? repos.get(out[i]!.repoId) : undefined);
    const lang = repo.language ?? "?";
    const runWith = (ls: (string | null | undefined)[]) => {
      let n = 0;
      for (const l of ls) {
        if (l === lang) n++;
        else break;
      }
      return n;
    };
    const langOk = (i: number) =>
      runWith([at(i - 1)?.language, at(i - 2)?.language]) + 1 + runWith([at(i)?.language, at(i + 1)?.language]) <= cfg.maxSameLanguageRun;
    // where the card belongs by score (keeps the list as close to
    // score-descending as the diversity constraints allow)
    let ideal = 0;
    while (ideal < out.length && out[ideal]!.score >= c.score) ideal++;
    // nearest language-valid position to the ideal slot (scan outward)
    let best = -1;
    for (let d = 0; best < 0 && d <= out.length + 1; d++) {
      if (ideal - d >= 0 && langOk(ideal - d)) best = ideal - d;
      else if (ideal + d <= out.length && langOk(ideal + d)) best = ideal + d;
    }
    if (best >= 0) out.splice(best, 0, c);
    else out.push(c); // unsatisfiable language constraint (too few distinct languages)
    used.add(c.repoId);
  }
  return out;
}

export function rankCandidates(
  candidates: CandidateInput[],
  repos: Map<number, RepoRow>,
  ctx: RankContext,
  seed: number,
): ScoredCandidate[] {
  const scored: ScoredCandidate[] = [];
  for (const c of candidates) {
    const repo = repos.get(c.repoId);
    if (!repo) continue;
    const features = computeFeatures(c, repo, ctx);
    const score = scoreFeatures(features);
    scored.push({ ...c, score, features, exploration: false });
  }
  // diversify first, then interleave exploration at fixed slots — interleaving
  // before diversify would be undone by its re-sort
  const diversified = diversify(scored, repos);
  return exploreInject(diversified, repos, seed);
}

export const currentModelVersion = () => RANKING_MODEL_VERSION;

// --- tiny deterministic PRNG (mulberry32) -------------------------------------------
function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
