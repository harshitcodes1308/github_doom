'use strict';
// RepoScroll frontend. Vanilla. Talks to the same-origin proxy in server.js;
// personalization + gamification live here in localStorage (no DB, PRD §2 non-goal).

// ---- language identity (GitHub's own palette) → each card's color ----
const LANG_COLOR = { JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5', Rust: '#dea584',
  Go: '#00ADD8', Java: '#b07219', C: '#8f8f8f', 'C++': '#f34b7d', 'C#': '#4ec06b', Ruby: '#e0536b',
  Swift: '#F05138', Kotlin: '#A97BFF', PHP: '#7a86b8', Dart: '#00B4AB', Shell: '#89e051', HTML: '#e34c26',
  CSS: '#8a63d2', Vue: '#41b883', Zig: '#ec915c', Elixir: '#9b7ac0', Scala: '#c22d40', Haskell: '#8f77c9',
  Lua: '#5b7fff', Clojure: '#db5855', Julia: '#a270ba', 'Objective-C': '#438eff', R: '#198CE7',
  Nix: '#7e7eff', Solidity: '#c99b6e', OCaml: '#f28c36', Svelte: '#ff6a3d' };
const ICON = {
  star: '<svg viewBox="0 0 24 24"><path d="M12 3.2l2.65 5.8 6.35.6-4.8 4.25 1.45 6.25L12 17.9 6.35 20.1 7.8 13.85 3 9.6l6.35-.6z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24"><path d="M6 3.5h12v17l-6-4-6 4z"/></svg>',
  book: '<svg viewBox="0 0 24 24"><path d="M4.5 5.2C4.5 4 5.5 3.2 6.8 3.2H19v14.4H6.8c-1.3 0-2.3.8-2.3 2z"/><path d="M4.5 19.6V5.2"/></svg>',
  share: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="2.3"/><circle cx="18" cy="6" r="2.3"/><circle cx="18" cy="18" r="2.3"/><path d="M8 11l8-4M8 13l8 4"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M12 5l7 9H5z"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/></svg>' };
const ONBOARD_LANGS = ['TypeScript', 'Python', 'Rust', 'Go', 'JavaScript', 'Swift', 'Kotlin', 'C++', 'Ruby', 'Zig', 'Elixir', 'Java'];
const ONBOARD_TOPICS = ['ai', 'cli', 'web', 'devtools', 'game', 'security', 'data', 'mobile'];
const FILTER_LANGS = ['', 'TypeScript', 'Python', 'Rust', 'Go', 'JavaScript', 'Swift', 'Kotlin', 'C++', 'Ruby'];

// ---- refs ----
const $ = (id) => document.getElementById(id);
const feed = $('feed'), scrim = $('scrim'), sheetContent = $('sheetContent'), onboard = $('onboard');
const authBtn = $('authBtn'), savedBtn = $('savedBtn'), savedN = $('savedN');
const filterBtn = $('filterBtn'), streakChip = $('streakChip'), streakN = $('streakN'), toastEl = $('toast');
const pushBtn = $('pushBtn'), leaderBtn = $('leaderBtn');
const bellBtn = $('bellBtn'), bellN = $('bellN'), feedTabs = $('feedTabs');

// ---- state ----
let loggedIn = false, me = null, repos = [], repoByName = new Map(), io = null, reduced = false;
let filter = { lang: '', topic: '' };
let feedMode = 'foryou'; // 'foryou' (taste-ranked pool) | 'following' (only builders you follow)
let unread = 0;          // notification count from /api/me, mirrored on the bell badge
const saved = new Set(getJSON('rs_saved', []));
const acted = new Set(), skipCounted = new Set(); // per session: don't count acted-on cards as skips

// ---- storage ----
function getJSON(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } }
const setJSON = (k, v) => localStorage.setItem(k, JSON.stringify(v));
let _hist;
function hist() {
  if (!_hist) _hist = getJSON('rs_hist', {});
  _hist.langWeight ||= {}; _hist.topicWeight ||= {}; _hist.skipCount ||= {}; _hist.starLog ||= [];
  return _hist;
}
const saveHist = () => setJSON('rs_hist', hist());
let _settings;
function settings() { if (!_settings) _settings = getJSON('rs_settings', {}); _settings.wildcardEvery ||= 6; _settings.onboarded ||= false; return _settings; }
const saveSettings = () => setJSON('rs_settings', settings());
const persistSaved = () => { setJSON('rs_saved', [...saved]); savedN.textContent = saved.size; };

// ---- learning signals (PRD §7) ----
function recordStar(r) {
  const h = hist();
  if (r.language) h.langWeight[r.language] = (h.langWeight[r.language] || 0) + 2;
  (r.topics || []).forEach((t) => (h.topicWeight[t] = (h.topicWeight[t] || 0) + 2));
  h.starLog.push({ lang: r.language || 'Other', at: Date.now() });
  saveHist();
}
function recordSave(r) { const h = hist(); (r.topics || []).forEach((t) => (h.topicWeight[t] = (h.topicWeight[t] || 0) + 1)); saveHist(); }
function recordSkip(r) {
  const h = hist();
  if (r.language) h.skipCount[r.language] = (h.skipCount[r.language] || 0) + 1;
  (r.topics || []).forEach((t) => (h.skipCount[t] = (h.skipCount[t] || 0) + 1));
  saveHist();
}

// ---- streak (PRD §8) ----
function updateStreak() {
  const today = new Date().toISOString().slice(0, 10);
  const s = getJSON('rs_streak', { last: '', count: 0 });
  if (s.last !== today) {
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    s.count = s.last === yesterday ? s.count + 1 : 1;
    s.last = today;
    setJSON('rs_streak', s);
  }
  return s.count;
}

// ---- helpers ----
// Broken images (avatars that 404, README images) remove themselves. This replaces
// the inline `onerror="this.remove()"` handlers, which the CSP (script-src 'self')
// blocks. The `error` event doesn't bubble, so we listen in the capture phase.
document.addEventListener('error', (e) => {
  const t = e.target;
  if (t && t.tagName === 'IMG') t.remove();
}, true);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);
// compact relative time ("3h", "2d", "just now") for notification rows
function timeAgo(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  const m = s / 60; if (m < 60) return `${Math.floor(m)}m`;
  const h = m / 60; if (h < 24) return `${Math.floor(h)}h`;
  const d = h / 24; if (d < 7) return `${Math.floor(d)}d`;
  return `${Math.floor(d / 7)}w`;
}
const langColor = (l) => LANG_COLOR[l] || hashColor(l || 'unknown');
function hashColor(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return `hsl(${h % 360} 52% 55%)`; }

// ---- rendering ----
const railBtn = (act, svg, label, on) => `<button class="railbtn ${act}${on ? ' on' : ''}" data-act="${act}" aria-label="${label}"><span class="ic">${svg}</span>${label}</button>`;
function cardHTML(r, i, starred) {
  const active = r.pushed_days <= 0 ? 'today' : `${r.pushed_days}d`;
  const hot = r.stars_per_week >= 100;
  const sub = r.submission && r.submittedBy;
  const badge = sub ? `<button class="builtby" data-builder="${esc(r.submittedBy.login)}" title="See @${esc(r.submittedBy.login)}'s profile">${r.submittedBy.avatar ? `<img src="${esc(r.submittedBy.avatar)}" alt="">` : ''}🚀 built by <b>@${esc(r.submittedBy.login)}</b></button>` : '';
  const upvote = sub ? `<button class="railbtn up${r.voted ? ' on' : ''}" data-act="up" aria-label="Upvote"><span class="ic">${ICON.up}</span><span class="cnt">${fmt(r.votes || 0)}</span></button>` : '';
  return `<section class="card" data-repo="${esc(r.full_name)}" data-clone="${esc(r.clone_url)}" style="--lc:${langColor(r.language)}">
    <div class="bg"></div><div class="grain"></div>
    <div class="content">
      <div class="eyebrow"><span class="rank">#${i + 1}</span><span>/</span><span>${sub ? 'community' : 'discover'}</span>${hot ? '<span>/</span><span class="heat">🔥 rising</span>' : ''}</div>
      ${badge}
      <div class="head">
        ${r.avatar ? `<img src="${esc(r.avatar)}" alt="">` : ''}
        <span class="owner">${esc(r.owner)}/</span>
        <span class="langchip"><span class="dot"></span>${esc(r.language || 'unknown')}</span>
      </div>
      <h2 class="repo">${esc(r.name)}</h2>
      <p class="desc">${r.description ? esc(r.description) : '<span class="empty">No description provided.</span>'}</p>
      ${r.topics.length ? `<div class="topics">${r.topics.slice(0, 5).map((t) => `<button class="topic" data-topic="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
      <div class="readout">
        <div><div class="val">${fmt(r.stars)}</div><div class="lbl">stars</div></div>
        <div><div class="val">${fmt(r.forks)}</div><div class="lbl">forks</div></div>
        <div><div class="val">${active}</div><div class="lbl">active</div></div>
        <div class="heat"><div class="val">~${fmt(r.stars_per_week)}</div><div class="lbl">stars/wk</div></div>
      </div>
    </div>
    <div class="rail">
      ${upvote}
      ${railBtn('star', ICON.star, 'Star', starred)}
      ${railBtn('save', ICON.bookmark, 'Save', saved.has(r.full_name))}
      ${railBtn('readme', ICON.book, 'Readme', false)}
      ${railBtn('share', ICON.share, 'Share', false)}
      <a class="railbtn" href="${esc(r.url)}" target="_blank" rel="noopener" aria-label="Open on GitHub"><span class="ic">${ICON.open}</span>Open</a>
    </div>
  </section>`;
}

async function loadFeed() {
  const q = new URLSearchParams();
  if (filter.lang) q.set('lang', filter.lang);
  if (filter.topic) q.set('topic', filter.topic);
  if (feedMode === 'following') q.set('mode', 'following');
  const data = await fetch('/api/feed?' + q).then((r) => r.json()).catch(() => null);
  if (!data || !data.repos || !data.repos.length) {
    feed.innerHTML = feedMode === 'following'
      ? `<section class="card"><div class="content"><h2 class="repo">Quiet in here</h2><p class="desc">Repos from builders you follow show up here. Tap a <b>🚀 built by</b> badge or a leaderboard name to find people, then follow them.</p></div></section>`
      : `<section class="card"><div class="content"><h2 class="repo">Nothing here</h2><p class="desc">No repos matched. Try clearing filters, or check the server / GitHub token.</p></div></section>`;
    observeSkips();
    return;
  }
  loggedIn = data.loggedIn; if (data.me) me = data.me; syncAuth();
  const starred = new Set(data.starred || []);
  repos = window.Rank.rankRepos(data.repos, hist(), { wildcardEvery: settings().wildcardEvery });
  repoByName = new Map(repos.map((r) => [r.full_name, r]));
  feed.innerHTML = repos.map((r, i) => cardHTML(r, i, starred.has(r.full_name))).join('');
  observeSkips();
  if (data.fallback) toast('Showing sample repos — connect GitHub or set GITHUB_TOKEN for the live feed.');
}

// scrolling past a card you didn't act on = a skip signal (PRD §4 "feed learns")
function observeSkips() {
  io?.disconnect();
  io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const fn = e.target.dataset.repo;
      if (e.isIntersecting) e.target.dataset.seen = '1';
      else if (e.target.dataset.seen && !acted.has(fn) && !skipCounted.has(fn)) {
        skipCounted.add(fn);
        const r = repoByName.get(fn);
        if (r) recordSkip(r);
      }
    }
  }, { threshold: 0.6 });
  feed.querySelectorAll('.card').forEach((c) => io.observe(c));
}

// ---- actions ----
async function toggleStar(r, btn) {
  if (!loggedIn) { toast('Connect GitHub to star for real ⭐'); return void setTimeout(() => (location.href = '/auth/login'), 700); }
  const wasOn = btn.classList.contains('on');
  btn.classList.toggle('on');
  if (!wasOn) { acted.add(r.full_name); burstAt(btn); }
  const res = await fetch(`/api/star?repo=${encodeURIComponent(r.full_name)}`, { method: wasOn ? 'DELETE' : 'PUT' });
  if (res.ok) { if (!wasOn) recordStar(r); return; }
  btn.classList.toggle('on'); // revert
  const err = await res.json().catch(() => ({}));
  if (err.error === 'not_connected' || err.error === 'reauth') { toast('Reconnect GitHub to star.', true); setTimeout(() => (location.href = '/auth/login'), 900); }
  else toast('Could not sync star to GitHub.', true);
}
function toggleSave(r, btn) {
  if (saved.has(r.full_name)) { saved.delete(r.full_name); btn.classList.remove('on'); }
  else { saved.add(r.full_name); btn.classList.add('on'); acted.add(r.full_name); recordSave(r); toast('Saved to your Later list'); }
  persistSaved();
}
const shareRepo = (r) => shareText(`${r.full_name} — ${r.description || 'worth a look'}\n${r.url}\n\nfound via RepoScroll`);

// upvote a community submission (optimistic, reconciled with the server count)
async function toggleVote(r, btn) {
  if (!loggedIn) { toast('Connect GitHub to upvote'); return void setTimeout(() => (location.href = '/auth/login'), 700); }
  const cntEl = btn.querySelector('.cnt');
  const wasOn = btn.classList.contains('on');
  btn.classList.toggle('on');
  if (cntEl) cntEl.textContent = fmt(Math.max(0, (r.votes || 0) + (wasOn ? -1 : 1)));
  if (!wasOn) burstAt(btn);
  const res = await fetch(`/api/vote?repo=${encodeURIComponent(r.full_name)}`, { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  if (res.ok) { r.votes = data.votes; r.voted = data.voted; btn.classList.toggle('on', !!data.voted); if (cntEl) cntEl.textContent = fmt(data.votes); return; }
  btn.classList.toggle('on', wasOn); if (cntEl) cntEl.textContent = fmt(r.votes || 0); // revert
  if (data.error === 'not_connected' || data.error === 'reauth') { toast('Reconnect GitHub to upvote.', true); setTimeout(() => (location.href = '/auth/login'), 900); }
  else toast('Could not record your vote.', true);
}

feed.addEventListener('click', (e) => {
  const builder = e.target.closest('[data-builder]');
  if (builder) return openProfile(builder.dataset.builder);
  const topic = e.target.closest('[data-topic]');
  if (topic) return applyTopic(topic.dataset.topic);
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const r = repoByName.get(b.closest('.card').dataset.repo);
  if (!r) return;
  ({ star: () => toggleStar(r, b), save: () => toggleSave(r, b), readme: () => openReadme(r.full_name), share: () => shareRepo(r), up: () => toggleVote(r, b) }[b.dataset.act]?.());
});
feed.addEventListener('dblclick', (e) => {
  const card = e.target.closest('.card');
  if (card && !e.target.closest('a,button')) toggleStar(repoByName.get(card.dataset.repo), card.querySelector('.railbtn.star'));
});
// the "scroll to explore" hint has done its job after the first scroll
feed.addEventListener('scroll', () => { const h = $('hint'); if (h) h.style.opacity = '0'; }, { once: true });

// ---- sheet plumbing ----
function openSheet(html) { sheetContent.innerHTML = html; scrim.classList.add('open'); }
const setSheet = (html) => (sheetContent.innerHTML = html);
const closeSheet = () => scrim.classList.remove('open');
scrim.addEventListener('click', (e) => { if (e.target === scrim || e.target.id === 'sheetClose') closeSheet(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

// GitHub renders the README to HTML but keeps in-repo links/images RELATIVE.
// Resolve them against the repo (HEAD = default branch) so logos, architecture
// diagrams (often a <picture> with a dark-mode srcset), and doc links resolve.
function absolutizeReadme(root, repo) {
  const rawBase = `https://raw.githubusercontent.com/${repo}/HEAD/`;   // images -> raw host
  const blobBase = `https://github.com/${repo}/blob/HEAD/`;           // links  -> repo view
  const fix = (val, base) => {
    if (!val || /^(#|mailto:|tel:|data:|[a-z][a-z0-9+.-]*:|\/\/)/i.test(val)) return val; // absolute / in-page → leave
    try { return new URL(val.replace(/^\//, ''), base).href; } catch { return val; }       // "/x" is repo-root-relative
  };
  const fixSrcset = (val, base) => val.split(',').map((part) => {
    const seg = part.trim().split(/\s+/); seg[0] = fix(seg[0], base); return seg.join(' ');
  }).join(', ');
  root.querySelectorAll('img[src]').forEach((img) => { img.setAttribute('src', fix(img.getAttribute('src'), rawBase)); img.loading = 'lazy'; });
  root.querySelectorAll('img[srcset], source[srcset]').forEach((el) => el.setAttribute('srcset', fixSrcset(el.getAttribute('srcset'), rawBase)));
  root.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (href.startsWith('#')) return;                    // in-page anchor stays in the sheet
    a.setAttribute('href', fix(href, blobBase));
    a.target = '_blank'; a.rel = 'noopener noreferrer';
  });
}

async function openReadme(repo) {
  openSheet(`<h3>${esc(repo.split('/')[1])}</h3><div class="sub">${esc(repo)} · readme</div><p class="empty">Loading…</p>`);
  const res = await fetch(`/api/readme?repo=${encodeURIComponent(repo)}`);
  const body = sheetContent.querySelector('p');
  if (!body) return;
  if (!res.ok) { body.textContent = 'README unavailable for this repo.'; return; }
  // GitHub returns sanitized HTML (scripts/handlers stripped) — safe to inject.
  const md = document.createElement('div');
  md.className = 'markdown-body';
  md.innerHTML = (await res.json()).html || '';
  absolutizeReadme(md, repo);
  body.replaceWith(md);
}

function openSaved() {
  const items = [...saved];
  openSheet(`<h3>Later</h3><div class="sub">${items.length} saved repo${items.length === 1 ? '' : 's'}</div>` +
    (items.length ? items.map((fn) =>
      `<div class="saved-item"><a class="fn" href="https://github.com/${esc(fn)}" target="_blank" rel="noopener">${esc(fn)}</a><button data-unsave="${esc(fn)}" aria-label="Remove">✕</button></div>`).join('')
      : '<p class="empty">Nothing saved yet — hit Save on a repo you want to revisit.</p>'));
}
sheetContent.addEventListener('click', (e) => {
  const un = e.target.closest('[data-unsave]');
  if (un) { saved.delete(un.dataset.unsave); persistSaved(); openSaved(); return; }
  if (e.target.closest('[data-open-push]')) return openPush();
  const push = e.target.closest('[data-push]');
  if (push) return pushRepo(push.dataset.push, push);
  const builder = e.target.closest('[data-builder]');
  if (builder) return openProfile(builder.dataset.builder);
  const stopic = e.target.closest('[data-topic]');
  if (stopic) return applyTopic(stopic.dataset.topic);
  const srd = e.target.closest('[data-readme]');
  if (srd) return openReadme(srd.dataset.readme);
  if (e.target.closest('[data-open-leader]')) return openExplore();
  if (e.target.closest('[data-logout]')) { fetch('/auth/logout', { method: 'POST' }).then(() => location.reload()); }
});

// "Your Stack" (PRD §8) — language breakdown from real GitHub stars, folded into
// the profile (self only; reading another user's stars needs their token).
async function loadStackInto(el) {
  if (!el) return;
  const d = await fetch('/api/stack').then((r) => r.json()).catch(() => null);
  if (!d || d.error || !d.languages || !d.languages.length) return; // silently skip on failure
  const top = d.languages.slice(0, 6), max = top[0][1];
  el.innerHTML = `<div class="pf-section">Your stack · ${d.total} stars${d.capped ? ' (recent 200)' : ''}</div>` +
    top.map(([lang, n]) => `<div class="bar-row"><div class="top"><span>${esc(lang)}</span><span>${n}</span></div>
      <div class="track"><div class="fill" style="width:${Math.round((n / max) * 100)}%;--bc:${langColor(lang)}"></div></div></div>`).join('');
}

// ---- daily push (share one repo you own into the shared feed) ----
function untilUtcMidnight() {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const ms = next - now, h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
const pushDoneHTML = () => `<h3>Pushed for today ✓</h3>
  <div class="push-done"><div class="big">🚀</div>
    <div class="cap">Your repo is live in the feed.<br>Next push unlocks in <b>${untilUtcMidnight()}</b>.</div></div>
  <button class="btn-ghost" data-open-leader style="margin-top:18px">See the leaderboard →</button>`;

async function openPush() {
  if (!loggedIn) { toast('Connect GitHub to push a repo'); return void setTimeout(() => (location.href = '/auth/login'), 700); }
  openSheet('<h3>Push a repo</h3><div class="sub">share one repo you built · 1 per day</div><p class="empty">Loading your repos…</p>');
  const d = await fetch('/api/my-repos').then((r) => r.json()).catch(() => null);
  if (!d || d.error) return setSheet('<h3>Push a repo</h3><p class="empty">Couldn\'t load your repos — try reconnecting GitHub.</p>');
  if (d.pushedToday) return setSheet(pushDoneHTML());
  const list = (d.repos || []);
  if (!list.length) return setSheet('<h3>Push a repo</h3><p class="empty">No public repos on your account to push yet.</p>');
  const items = list.map((r) => `<button class="pick" data-push="${esc(r.full_name)}">
      <span class="dot" style="background:${langColor(r.language)}"></span>
      <span class="nm"><b>${esc(r.name)}</b><span>${r.description ? esc(r.description) : (r.language ? esc(r.language) : 'No description')}</span></span>
      <span class="st">★ ${fmt(r.stars)}</span><span class="go">＋</span></button>`).join('');
  setSheet(`<h3>Push a repo</h3><div class="sub">pick one you built — it goes live in everyone's feed (1/day)</div>${items}`);
}

async function pushRepo(fullName, btn) {
  const go = btn && btn.querySelector('.go');
  if (btn) { btn.disabled = true; if (go) go.textContent = '…'; }
  const res = await fetch(`/api/push?repo=${encodeURIComponent(fullName)}`, { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  if (res.ok) { closeSheet(); toast(`🚀 ${fullName.split('/')[1]} is live in the feed!`); loadFeed(); return; }
  const msg = {
    already_pushed_today: 'You already pushed today — come back tomorrow.',
    dup_repo: 'That repo is already in the feed.',
    not_owner: 'You can only push repos you own.',
    private_repo: 'Only public repos can be pushed.',
    repo_not_found: 'Could not find that repo on GitHub.',
    not_connected: 'Connect GitHub to push.', reauth: 'Reconnect GitHub to push.',
  }[data.error] || 'Could not push that repo.';
  toast(msg, true);
  if (data.error === 'already_pushed_today') setSheet(pushDoneHTML());
  else if (btn) { btn.disabled = false; if (go) go.textContent = '＋'; }
}

// ---- profile (GitHub-connected hub: identity, reputation, stack, pushes) ----
function levelFor(rep) {
  const tiers = [[0, 'Newcomer', '🌱'], [10, 'Contributor', '🔧'], [50, 'Builder', '⚙️'],
    [200, 'Maker', '🛠️'], [1000, 'Luminary', '✨'], [5000, 'Legend', '👑']];
  let cur = tiers[0];
  for (const tItem of tiers) if (rep >= tItem[0]) cur = tItem;
  const nxt = tiers[tiers.indexOf(cur) + 1];
  return { name: cur[1], emoji: cur[2], next: nxt ? `${fmt(nxt[0] - rep)} to ${nxt[1]}` : 'max level' };
}

async function openProfile(login) {
  if (!login && !loggedIn) { toast('Connect GitHub to see your profile'); return void setTimeout(() => (location.href = '/auth/login'), 700); }
  openSheet(`<h3>${login ? '@' + esc(login) : 'Your profile'}</h3><div class="sub">loading…</div>`);
  const d = await fetch('/api/profile' + (login ? '?login=' + encodeURIComponent(login) : '')).then((r) => r.json()).catch(() => null);
  if (!d || d.error) return setSheet('<h3>Profile</h3><p class="empty">Couldn\'t load this profile.</p>');
  const p = d.profile, lv = levelFor(d.reputation), streak = getJSON('rs_streak', { count: 0 }).count || 0;
  const meta = [
    `<span><b>${fmt(p.followers)}</b> followers</span>`,
    `<span><b>${fmt(p.public_repos)}</b> repos</span>`,
    p.location ? `<span>📍 ${esc(p.location)}</span>` : '',
    p.company ? `<span>${esc(p.company)}</span>` : '',
  ].filter(Boolean).join('');
  const tiles = (d.isSelf
    ? [['gold', d.pushedCount, 'pushed'], ['gold', d.reputation, 'upvotes'], ['', streak, 'day streak'], ['', saved.size, 'saved']]
    : [['gold', d.pushedCount, 'pushed'], ['gold', d.reputation, 'upvotes'], ['', p.followers, 'followers'], ['', p.public_repos, 'repos']]
  ).map(([c, v, l]) => `<div class="tile ${c}"><div class="v">${fmt(v)}</div><div class="l">${l}</div></div>`).join('');
  const pushed = d.submissions || [];
  const pushedHTML = pushed.length ? pushed.map((s, i) => `<div class="sub-item"><span class="rk">${i + 1}</span>
      <span class="nm"><a class="fn" href="https://github.com/${esc(s.full_name)}" target="_blank" rel="noopener">${esc(s.full_name)}</a>
      <span class="ds">${s.description ? esc(s.description) : (s.language || 'repo')}</span></span>
      <span class="vt">▲ ${fmt(s.votes)}</span></div>`).join('')
    : `<p class="empty">${d.isSelf ? "You haven't pushed a repo yet — tap ＋ to share one." : 'No repos pushed yet.'}</p>`;
  // you can only follow builders who've joined RepoScroll (onPlatform), never yourself
  const canFollow = loggedIn && !d.isSelf && d.onPlatform;
  const followBtnHTML = canFollow
    ? `<button class="${d.following ? 'btn-ghost fl following' : 'btn-primary fl'}" id="followBtn">${d.following ? '✓ Following' : '＋ Follow'}</button>`
    : '';
  setSheet(`<div class="pf-hero">
      ${p.avatar ? `<img class="av" src="${esc(p.avatar)}" alt="">` : ''}
      <div class="pf-id"><div class="pf-name">${esc(p.name || p.login)}</div><div class="pf-login">@${esc(p.login)}</div>
        <a class="pf-gh" href="${esc(p.html_url)}" target="_blank" rel="noopener">⚡ Connected via GitHub</a></div></div>
    ${p.bio ? `<p class="pf-bio">${esc(p.bio)}</p>` : ''}
    <div class="pf-meta">${meta}</div>
    ${d.onPlatform ? `<div class="pf-follows"><b id="followCount">${fmt(d.platformFollowers)}</b> followers<span class="sep">·</span><b>${fmt(d.platformFollowing)}</b> following<span class="sep">·</span>on RepoScroll</div>` : ''}
    <div class="pf-level"><span class="lv">${lv.emoji} ${esc(lv.name)}</span><span class="rep">${fmt(d.reputation)} upvotes earned<br>${lv.next}</span></div>
    <div class="tiles">${tiles}</div>
    <div id="pfStack"></div>
    <div class="pf-section">Pushed${pushed.length ? ' · ' + pushed.length : ''}</div>${pushedHTML}
    <div class="pf-actions">
      ${d.isSelf ? '<button class="btn-primary" data-open-push>Push a repo</button>' : followBtnHTML}
      <button class="${d.isSelf || canFollow ? 'btn-ghost' : 'btn-primary'}" id="shareProfile">Share</button>
      ${d.isSelf ? '<button class="btn-ghost" data-logout>Log out</button>' : ''}</div>`);
  if (d.isSelf) loadStackInto($('pfStack'));
  $('shareProfile')?.addEventListener('click', () => shareProfileImage(p, d, lv));
  $('followBtn')?.addEventListener('click', (e) => toggleFollowUser(p.login, e.currentTarget));
}

// ---- Explore (discover builders + fresh community pushes) ----
// Folds the old leaderboard in: builder search (empty = reputation-ranked, i.e.
// "top builders") + community pushes sorted hot|new|top + topic chips that open
// a filtered feed. Rows reuse the .lb-row look.
const EXPLORE_TOPICS = ['ai', 'cli', 'web', 'api', 'game', 'database', 'devtools', 'security', 'machine-learning', 'react'];
let exSort = 'hot';
const exBuilderRow = (b, i) => `<button class="lb-row" data-builder="${esc(b.login)}">
    <span class="rk ${i < 3 ? 'top' : ''}">${i + 1}</span>
    ${b.avatar ? `<img src="${esc(b.avatar)}" alt="">` : ''}
    <span class="nm"><span class="a">@${esc(b.login)}</span><span class="b">${fmt(b.pushed)} pushed</span></span>
    <span class="vt">${fmt(b.reputation)} ▲</span></button>`;
const exSubRow = (s) => `<button class="lb-row" data-readme="${esc(s.full_name)}">
    ${s.submittedBy.avatar ? `<img src="${esc(s.submittedBy.avatar)}" alt="">` : ''}
    <span class="nm"><span class="a">${esc(s.full_name)}</span><span class="b">by @${esc(s.submittedBy.login)}${s.language ? ' · ' + esc(s.language) : ''}</span></span>
    <span class="vt">▲ ${fmt(s.votes)}</span></button>`;

async function loadExploreBuilders(q) {
  const d = await fetch('/api/builders?q=' + encodeURIComponent(q || '')).then((r) => r.json()).catch(() => null);
  const box = $('exBuilders'); if (!box) return; // sheet closed/changed while loading
  const list = (d && d.builders) || [];
  box.innerHTML = list.length ? list.map(exBuilderRow).join('')
    : `<p class="empty">No builders${q ? ` match “${esc(q)}”` : ' yet'}.</p>`;
}
async function loadExploreSubs() {
  const d = await fetch('/api/submissions?sort=' + exSort).then((r) => r.json()).catch(() => null);
  const box = $('exSubs'); if (!box) return;
  const list = (d && d.submissions) || [];
  box.innerHTML = list.length ? list.map(exSubRow).join('')
    : '<p class="empty">No repos pushed yet — be the first with ＋.</p>';
}

async function openExplore() {
  exSort = 'hot';
  openSheet(`<h3>Explore</h3><div class="sub">discover builders &amp; fresh pushes</div>
    <div class="pf-section">Builders</div>
    <input id="exSearch" class="ex-search" type="search" placeholder="Search builders by name…" autocomplete="off" maxlength="40">
    <div id="exBuilders"><p class="empty">Loading…</p></div>
    <div class="pf-section">Community pushes</div>
    <div class="ex-tabs" id="exSort" role="tablist" aria-label="Sort pushes">
      <button role="tab" data-sort="hot" aria-selected="true">🔥 Hot</button>
      <button role="tab" data-sort="new" aria-selected="false">🆕 New</button>
      <button role="tab" data-sort="top" aria-selected="false">🏆 Top</button></div>
    <div id="exSubs"><p class="empty">Loading…</p></div>
    <div class="pf-section">Browse topics</div>
    <div class="ex-topics">${EXPLORE_TOPICS.map((t) => `<button class="topic" data-topic="${esc(t)}">${esc(t)}</button>`).join('')}</div>`);
  loadExploreBuilders('');
  loadExploreSubs();
  const search = $('exSearch');
  let deb;
  search?.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(() => loadExploreBuilders(search.value.trim()), 220); });
  $('exSort')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sort]'); if (!b) return;
    exSort = b.dataset.sort;
    $('exSort').querySelectorAll('button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    loadExploreSubs();
  });
}

// ---- notifications (upvotes on your pushes + new followers) ----
async function openNotifications() {
  if (!loggedIn) { toast('Connect GitHub to see notifications'); return void setTimeout(() => (location.href = '/auth/login'), 700); }
  openSheet('<h3>Notifications</h3><div class="sub">loading…</div>');
  const d = await fetch('/api/notifications').then((r) => r.json()).catch(() => null);
  if (!d || d.error) return setSheet('<h3>Notifications</h3><p class="empty">Couldn\'t load notifications.</p>');
  const items = d.notifications || [];
  const line = (n) => {
    const who = `<b>@${esc(n.actor.login)}</b>`;
    if (n.type === 'follow') return { ico: '👤', tx: `${who} followed you`, ds: 'View their profile' };
    return { ico: '▲', tx: `${who} upvoted your push`, ds: n.repo ? esc(n.repo) : 'a repo you pushed' };
  };
  const rows = items.map((n) => { const l = line(n);
    return `<button class="nt-item${n.read ? '' : ' unread'}" data-builder="${esc(n.actor.login)}">
      <span class="ico">${l.ico}</span>
      ${n.actor.avatar ? `<img src="${esc(n.actor.avatar)}" alt="">` : ''}
      <span class="tx">${l.tx}<span class="ds">${l.ds} · ${timeAgo(n.createdAtMs)}</span></span></button>`;
  }).join('') || '<p class="empty">No notifications yet. Push a repo and get upvotes, or gain a follower.</p>';
  setSheet(`<h3>Notifications</h3><div class="sub">upvotes on your pushes · new followers</div>${rows}`);
  // opening the list clears the unread state (server + bell badge)
  if (unread > 0) { fetch('/api/notifications/read', { method: 'POST' }).catch(() => {}); unread = 0; syncBell(); }
}

// follow / unfollow a builder from their profile (optimistic, reconciled)
async function toggleFollowUser(login, btn) {
  if (!loggedIn) { toast('Connect GitHub to follow builders'); return void setTimeout(() => (location.href = '/auth/login'), 700); }
  const wasFollowing = btn.classList.contains('following');
  btn.disabled = true;
  const res = await fetch(`/api/follow?login=${encodeURIComponent(login)}`, { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  btn.disabled = false;
  if (!res.ok) {
    const msg = { not_on_platform: `@${login} hasn't joined RepoScroll yet.`, cannot_follow_self: "That's you!",
      not_connected: 'Connect GitHub to follow.', reauth: 'Reconnect GitHub to follow.' }[data.error] || 'Could not update follow.';
    toast(msg, true);
    if (data.error === 'reauth' || data.error === 'not_connected') setTimeout(() => (location.href = '/auth/login'), 900);
    return;
  }
  applyFollowState(btn, data.following);
  const cnt = $('followCount');
  if (cnt) cnt.textContent = fmt(data.followers);
  if (data.following && !wasFollowing) toast(`Following @${login} — their pushes are in your Following feed`);
}
function applyFollowState(btn, following) {
  btn.classList.toggle('following', following);
  btn.className = (following ? 'btn-ghost' : 'btn-primary') + ' fl' + (following ? ' following' : '');
  btn.textContent = following ? '✓ Following' : '＋ Follow';
}

// weekly recap + streak (PRD §8)
function openRecap() {
  const s = getJSON('rs_streak', { count: 0 }).count || 0;
  const weekAgo = Date.now() - 7 * 86400000;
  const recent = hist().starLog.filter((e) => e.at >= weekAgo);
  const byLang = {}; recent.forEach((e) => (byLang[e.lang] = (byLang[e.lang] || 0) + 1));
  const top = Object.entries(byLang).sort((a, b) => b[1] - a[1])[0];
  const line = recent.length ? `You starred ${recent.length} repo${recent.length > 1 ? 's' : ''} this week${top ? `, mostly ${top[0]}` : ''}.` : 'No stars yet this week — start scrolling.';
  openSheet(`<h3>This week</h3><div class="sub">discovery streak</div>
    <div class="stat-hero"><span class="big">${s}</span><span class="cap">day${s === 1 ? '' : 's'} in a row 🔥</span></div>
    <p style="font-size:1.1rem;line-height:1.5;margin-bottom:20px">${esc(line)}</p>
    <button class="btn-primary" id="shareRecap">Share recap</button>`);
  $('shareRecap')?.addEventListener('click', () => shareText(`${line} 🔥 ${s}-day discovery streak on RepoScroll.`));
}

// ---- onboarding (PRD Phase 3) ----
function maybeOnboard() {
  if (settings().onboarded) return false;
  const sel = { lang: new Set(), topic: new Set() };
  const chips = (arr, kind) => arr.map((x) =>
    `<button class="choice" data-kind="${kind}" data-val="${esc(x)}" aria-pressed="false">${kind === 'lang' ? `<span class="dot" style="background:${langColor(x)}"></span>` : ''}${esc(x)}</button>`).join('');
  $('onboardContent').innerHTML = `<div class="kicker">Welcome</div><h3>Tune your feed</h3>
    <div class="sub">Pick what you're into — we'll rank repos toward it and still slip in the odd wildcard.</div>
    <div class="section-label">Languages</div><div class="choices">${chips(ONBOARD_LANGS, 'lang')}</div>
    <div class="section-label">Topics</div><div class="choices">${chips(ONBOARD_TOPICS, 'topic')}</div>
    <button class="btn-primary" id="obDone">Start scrolling</button>
    <button class="btn-ghost" id="obSkip">Skip — just show me what's trending</button>`;
  onboard.classList.add('open');
  onboard.querySelectorAll('.choice').forEach((c) => c.addEventListener('click', () => {
    const on = c.getAttribute('aria-pressed') === 'true';
    c.setAttribute('aria-pressed', String(!on));
    const set = sel[c.dataset.kind]; on ? set.delete(c.dataset.val) : set.add(c.dataset.val);
  }));
  const finish = (seed) => {
    settings().onboarded = true; saveSettings();
    if (seed) { const h = hist(); sel.lang.forEach((l) => (h.langWeight[l] = (h.langWeight[l] || 0) + 2)); sel.topic.forEach((t) => (h.topicWeight[t] = (h.topicWeight[t] || 0) + 2)); saveHist(); }
    onboard.classList.remove('open'); loadFeed();
  };
  $('obDone').addEventListener('click', () => finish(true));
  $('obSkip').addEventListener('click', () => finish(false));
  return true;
}

// ---- filter + wildcard tuning (PRD Phase 3) ----
const sanitizeTopic = (s) => (s.match(/[A-Za-z0-9+#.-]+/) || [''])[0];
function applyTopic(t) { filter = { lang: '', topic: sanitizeTopic(t) }; syncFilterChip(); closeSheet(); loadFeed(); toast(`Filtered to “${filter.topic}”`); }
function openFilter() {
  const s = settings();
  const chips = FILTER_LANGS.map((l) =>
    `<button class="choice" data-lang="${esc(l)}" aria-pressed="${filter.lang === l}">${l ? `<span class="dot" style="background:${langColor(l)}"></span>${esc(l)}` : 'Any'}</button>`).join('');
  openSheet(`<h3>Filter & tune</h3><div class="sub">Shape the pool — we personalize the order.</div>
    <div class="section-label">Language</div><div class="choices" id="fLangs">${chips}</div>
    <div class="section-label">Topic</div><input class="field" id="fTopic" placeholder="e.g. ai, cli, game" value="${esc(filter.topic)}">
    <div class="section-label" id="fWildLbl">Wildcard: 1 surprise every ${s.wildcardEvery} repos</div>
    <input class="range" id="fWild" type="range" min="3" max="10" value="${s.wildcardEvery}">
    <button class="btn-primary" id="fApply">Apply</button>
    ${filter.lang || filter.topic ? '<button class="btn-ghost" id="fClear">Clear filters</button>' : ''}`);
  let pickLang = filter.lang;
  sheetContent.querySelectorAll('#fLangs .choice').forEach((c) => c.addEventListener('click', () => {
    sheetContent.querySelectorAll('#fLangs .choice').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    c.setAttribute('aria-pressed', 'true'); pickLang = c.dataset.lang;
  }));
  $('fWild').addEventListener('input', (e) => { settings().wildcardEvery = +e.target.value; saveSettings(); $('fWildLbl').textContent = `Wildcard: 1 surprise every ${e.target.value} repos`; });
  $('fApply').addEventListener('click', () => { filter = { lang: pickLang, topic: sanitizeTopic($('fTopic').value) }; syncFilterChip(); closeSheet(); loadFeed(); });
  $('fClear')?.addEventListener('click', () => { filter = { lang: '', topic: '' }; syncFilterChip(); closeSheet(); loadFeed(); });
}
const syncFilterChip = () => filterBtn.classList.toggle('gold', !!(filter.lang || filter.topic));

// ---- share ----
async function shareText(text) {
  if (navigator.share) { try { await navigator.share({ text }); return; } catch { /* cancelled */ } }
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); } catch { toast('Sharing not available here', true); }
}
// Shareable profile card. GitHub avatars aren't CORS-enabled, so we draw text
// only (drawing the avatar would taint the canvas and break toBlob()).
function shareProfileImage(p, d, lv) {
  const cv = document.createElement('canvas'); cv.width = 1080; cv.height = 1080;
  const g = cv.getContext('2d');
  g.fillStyle = '#0d0b14'; g.fillRect(0, 0, 1080, 1080);
  g.fillStyle = '#ffc63d'; g.font = '700 40px "JetBrains Mono", monospace'; g.fillText('RepoScroll', 80, 140);
  g.fillStyle = '#f6f5fb'; g.font = '700 84px "Clash Display", sans-serif'; g.fillText((p.name || p.login).slice(0, 18), 80, 320);
  g.fillStyle = '#928da8'; g.font = '34px "JetBrains Mono", monospace'; g.fillText('@' + p.login, 82, 375);
  g.fillStyle = '#ffc63d'; g.font = '700 46px "Clash Display", sans-serif'; g.fillText(`${lv.emoji} ${lv.name}`, 80, 480);
  const stats = [[d.pushedCount, 'pushed'], [d.reputation, 'upvotes'], [p.followers, 'followers']];
  let x = 80;
  for (const [v, l] of stats) {
    g.fillStyle = '#f6f5fb'; g.font = '700 96px "Clash Display", sans-serif'; g.fillText(String(v), x, 680);
    g.fillStyle = '#928da8'; g.font = '28px "JetBrains Mono", monospace'; g.fillText(l, x, 725);
    x += 330;
  }
  g.fillStyle = '#928da8'; g.font = '30px "JetBrains Mono", monospace'; g.fillText('find & share repos · reposcroll', 80, 1000);
  cv.toBlob(async (blob) => {
    const file = new File([blob], 'reposcroll-profile.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], text: `My RepoScroll profile — ${lv.name}` }); return; } catch { /* cancelled */ } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'reposcroll-profile.png'; a.click(); toast('Profile image downloaded');
  });
}

// ---- effects ----
function toast(msg, err) {
  toastEl.textContent = msg; toastEl.classList.toggle('err', !!err); toastEl.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => toastEl.classList.remove('show'), 2600);
}
function burstAt(el) {
  if (reduced) return;
  const r = el.getBoundingClientRect(), layer = $('burst'), x = r.left + r.width / 2, y = r.top + r.height / 2;
  for (let i = 0; i < 14; i++) {
    const s = document.createElement('span'); s.className = 'spark';
    const a = (Math.PI * 2 * i) / 14, d = 42 + Math.random() * 42;
    s.style.left = x + 'px'; s.style.top = y + 'px';
    s.style.setProperty('--dx', Math.cos(a) * d + 'px'); s.style.setProperty('--dy', Math.sin(a) * d + 'px');
    layer.appendChild(s); s.addEventListener('animationend', () => s.remove());
  }
}

// ---- auth ----
function syncAuth() {
  if (loggedIn && me && me.avatar) {
    authBtn.className = 'chip gold avatar'; authBtn.title = 'Your profile';
    authBtn.innerHTML = `<img class="av" src="${esc(me.avatar)}" alt="you">`;
  } else {
    authBtn.className = loggedIn ? 'chip gold' : 'chip'; authBtn.title = loggedIn ? 'Your profile' : 'Connect GitHub';
    authBtn.textContent = loggedIn ? '✓ Connected' : 'Connect';
  }
  // the social surfaces (bell + For you/Following) only exist for signed-in builders
  bellBtn.hidden = !loggedIn;
  feedTabs.hidden = !loggedIn;
  if (!loggedIn) { feedMode = 'foryou'; syncFeedTabs(); }
  syncBell();
}
function syncBell() {
  const show = loggedIn && unread > 0;
  bellN.hidden = !show;
  if (show) bellN.textContent = unread > 99 ? '99+' : String(unread);
}
const syncFeedTabs = () => feedTabs.querySelectorAll('button').forEach((b) =>
  b.setAttribute('aria-selected', String(b.dataset.mode === feedMode)));
authBtn.addEventListener('click', () => {
  if (!loggedIn) return void (location.href = '/auth/login');
  openProfile(); // your own profile (logout lives inside it)
});
savedBtn.addEventListener('click', openSaved);
pushBtn.addEventListener('click', openPush);
leaderBtn.addEventListener('click', openExplore);
filterBtn.addEventListener('click', openFilter);
streakChip.addEventListener('click', openRecap);
bellBtn.addEventListener('click', openNotifications);
// For you / Following segmented control
feedTabs.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b || b.dataset.mode === feedMode) return;
  feedMode = b.dataset.mode; syncFeedTabs();
  feed.scrollTo({ top: 0 }); loadFeed();
});

// ---- init ----
(async function init() {
  reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  persistSaved();
  const streak = updateStreak();
  if (streak > 0) { streakChip.hidden = false; streakN.textContent = streak; }
  const meResp = await fetch('/api/me').then((r) => r.json()).catch(() => ({ loggedIn: false }));
  loggedIn = meResp.loggedIn; me = meResp.user || null; unread = meResp.unread || 0; syncAuth();
  if (!maybeOnboard()) loadFeed();
})();
