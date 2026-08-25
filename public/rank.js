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

  // Returns a reordered copy. Ties keep the incoming (trending) order.
  // Wildcard injection: every `wildcardEvery` slots, surface an unfamiliar-language
  // repo so the feed doesn't become an echo chamber.
  function rankRepos(repos, hist, opts) {
    hist = hist || {}; opts = opts || {};
    const every = Math.max(2, opts.wildcardEvery || 6);
    const ranked = repos
      .map((r, i) => ({ r, i, s: score(r, hist) }))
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

  const api = { rankRepos, score, familiarLangs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Rank = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
