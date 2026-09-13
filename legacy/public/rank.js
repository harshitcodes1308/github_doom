'use strict';
// Pure feed-ranking core (PRD §7). No DOM/localStorage/network — so it runs in
// the browser (window.Rank) AND under node for the self-check.
(function (root) {
  // languages the user has shown positive interest in (starred or onboarding)
  function familiarLangs(hist) {
    const lw = hist.langWeight || {};
    return new Set(Object.keys(lw).filter((l) => lw[l] > 0));
  }

  // PRD weights: +2 starred lang/topic, +1 saved topic, -2 repeatedly-skipped
  function score(repo, hist) {
    const lw = hist.langWeight || {}, tw = hist.topicWeight || {}, sk = hist.skipCount || {};
    const topics = repo.topics || [];
    let s = 0;
    if ((lw[repo.language] || 0) > 0) s += 2;
    if (topics.some((t) => (tw[t] || 0) >= 2)) s += 2;      // topic earned from a star
    else if (topics.some((t) => (tw[t] || 0) > 0)) s += 1;  // topic earned from a save
    const skippedHard = (k) => (sk[k] || 0) >= 2;           // "repeatedly"
    if (skippedHard(repo.language) || topics.some(skippedHard)) s -= 2;
    return s;
  }

  // ---- taste-first blend (the user's ranking choice) --------------------------
  // Each repo's final score blends three NORMALIZED (0..1) terms, with personal
  // taste the dominant single factor. The community term is an HN-style "hot"
  // score (upvotes discounted by age) — 0 for plain trending repos and voteless
  // submissions, so a feed with no hot submissions ranks exactly as before.
  const WEIGHTS = { taste: 0.55, hot: 0.35, vel: 0.10 };
  const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  // score() spans roughly [-2, +4] → map linearly into 0..1 (monotonic, stable).
  const normTaste = (s) => clamp01((Math.max(-2, Math.min(4, s)) + 2) / 6);
  const normVel = (sp) => Math.log10(1 + Math.max(0, sp || 0)) / Math.log10(5001);     // saturates ~5k/wk

  // HN-style hotness: upvotes discounted by age. More votes ranks higher, older
  // ranks lower; gravity 1.5 means a day-old push needs many more votes to match
  // a fresh one.  hot(v, age) = v / (age + 2)^1.5   (monotonic ↑ in v, ↓ in age)
  function hotScore(votes, ageHours) {
    return Math.max(0, votes || 0) / Math.pow(Math.max(0, ageHours || 0) + 2, 1.5);
  }
  const HOT_MAX = 18; // ≈ hotScore(50 votes, age 0) — the practical ceiling
  const normHot = (h) => clamp01(Math.log2(1 + h) / Math.log2(1 + HOT_MAX));
  function repoHot(repo, now) {                                                         // submissions only
    if (!repo.submission || !repo.submittedAtMs) return 0;
    return hotScore(repo.votes, (now - repo.submittedAtMs) / 3600000);
  }
  function finalScore(repo, hist, now) {
    return WEIGHTS.taste * normTaste(score(repo, hist))
      + WEIGHTS.hot * normHot(repoHot(repo, now))
      + WEIGHTS.vel * normVel(repo.stars_per_week);
  }

  // Returns a reordered copy. Ties keep the incoming (trending) order.
  // Wildcard injection: every `wildcardEvery` slots, surface an unfamiliar-language
  // repo so the feed doesn't become an echo chamber.
  function rankRepos(repos, hist, opts) {
    hist = hist || {}; opts = opts || {};
    const every = Math.max(2, opts.wildcardEvery || 6);
    const now = opts.now || Date.now();
    const ranked = repos
      .map((r, i) => ({ r, i, s: finalScore(r, hist, now) }))
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map((x) => x.r);

    const fam = familiarLangs(hist);
    if (!fam.size) return ranked; // no taste yet → pure trending, nothing to diversify against

    const familiar = [], wild = [];
    for (const r of ranked) (r.language && !fam.has(r.language) ? wild : familiar).push(r);
    if (!wild.length) return ranked;

    const out = [];
    let fi = 0, wi = 0;
    for (let pos = 0; fi < familiar.length || wi < wild.length; pos++) {
      const wildSlot = (pos + 1) % every === 0;
      if (wildSlot && wi < wild.length) out.push(wild[wi++]);
      else if (fi < familiar.length) out.push(familiar[fi++]);
      else out.push(wild[wi++]);
    }
    return out;
  }

  const api = { rankRepos, score, finalScore, hotScore, familiarLangs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Rank = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
