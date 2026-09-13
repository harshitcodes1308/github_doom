/**
 * Versioned ranking configuration. The ONLY home of ranking coefficients —
 * nothing else in the codebase hardcodes weights. Bump RANKING_MODEL_VERSION
 * when changing values so every recommendation_request records what produced it.
 */
export const RANKING_MODEL_VERSION = "v1";

export const rankingConfig = {
  /**
   * STAGE D weights. Sum ≈ 1. interest dominates by design: a wrong-but-hot
   * repo is a bad card; a right-but-quiet repo is exactly what discovery means.
   */
  stageWeights: {
    interest: 0.3,
    momentum: 0.17,
    collaborative: 0.13,
    quality: 0.1,
    social: 0.08,
    freshness: 0.08,
    novelty: 0.07,
    exploration: 0.07,
  },

  /** STAGE E target — multi-objective utilities we architect toward (not trained yet). */
  utilityWeights: {
    star: 3.0,
    save: 2.5,
    share: 2.0,
    comment: 1.8,
    openGithub: 1.3,
    deepRead: 0.8,
    quickSkip: -2.0,
  },

  /** Event → taste-vector weight (positive signals). Star is the strongest signal we have. */
  signalWeights: {
    star: 6,
    save: 4,
    share: 3,
    comment: 3,
    openGithub: 2,
    readme_open: 1.5,
    readme_dwell: 1,
    follow_builder: 1,
    dwell_long: 1,
    scroll_back: 1.5,
    impression: 0.1,
  },

  negativeSignalWeights: {
    not_interested: 8,
    star_unstar: 5, // star then unstar within a short window
    skip_fast_streak: 2, // repeated fast skips on same topic/language
    skip_fast: 0.5,
  },

  /** Long-term vs session blend. sessionWeight rises with coherent recent activity. */
  sessionBlend: {
    min: 0.15,
    max: 0.6,
    coherenceThreshold: 3, // coherent same-topic interactions needed to hit max
  },

  exploration: {
    /** fraction of eligible feed slots for exploration (10–20%) */
    epsilon: 0.15,
    /** exploration candidates must clear this quality score */
    minQuality: 0.35,
    minStars: 15,
  },

  diversity: {
    /** max consecutive cards sharing a language */
    maxSameLanguageRun: 2,
    /** max cards from one owner within a 10-card window */
    maxOwnerInWindow: 2,
    /** max consecutive cards from one candidate source */
    maxSameSourceRun: 3,
    /** MMR-style penalty applied per same-language adjacency */
    adjacencyPenalty: 0.08,
  },

  freshness: {
    halfLifeDays: 21, // repo age half-life for the freshness feature
    pushBoostDays: 3, // community push recency window
  },

  penalties: {
    notInterested: 1000, // hard filter anyway; belt-and-suspenders
    repeatedImpressions: 0.12, // per prior impression of the same repo (decay factor)
    seenRecently: 0.5,
  },
} as const;

export type RankingConfig = typeof rankingConfig;
