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
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/></svg>' };
const ONBOARD_LANGS = ['TypeScript', 'Python', 'Rust', 'Go', 'JavaScript', 'Swift', 'Kotlin', 'C++', 'Ruby', 'Zig', 'Elixir', 'Java'];
const ONBOARD_TOPICS = ['ai', 'cli', 'web', 'devtools', 'game', 'security', 'data', 'mobile'];
const FILTER_LANGS = ['', 'TypeScript', 'Python', 'Rust', 'Go', 'JavaScript', 'Swift', 'Kotlin', 'C++', 'Ruby'];

// ---- refs ----
const $ = (id) => document.getElementById(id);
const feed = $('feed'), scrim = $('scrim'), sheetContent = $('sheetContent'), onboard = $('onboard');
const authBtn = $('authBtn'), savedBtn = $('savedBtn'), savedN = $('savedN'), stackBtn = $('stackBtn');
const filterBtn = $('filterBtn'), streakChip = $('streakChip'), streakN = $('streakN'), toastEl = $('toast');

// ---- state ----
let loggedIn = false, repos = [], repoByName = new Map(), io = null, reduced = false;
let filter = { lang: '', topic: '' };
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
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);
const langColor = (l) => LANG_COLOR[l] || hashColor(l || 'unknown');
function hashColor(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return `hsl(${h % 360} 52% 55%)`; }

// ---- rendering ----
const railBtn = (act, svg, label, on) => `<button class="railbtn ${act}${on ? ' on' : ''}" data-act="${act}" aria-label="${label}"><span class="ic">${svg}</span>${label}</button>`;
function cardHTML(r, i, starred) {
  const active = r.pushed_days <= 0 ? 'today' : `${r.pushed_days}d`;
  const hot = r.stars_per_week >= 100;
  return `<section class="card" data-repo="${esc(r.full_name)}" data-clone="${esc(r.clone_url)}" style="--lc:${langColor(r.language)}">
    <div class="bg"></div><div class="grain"></div>
    <div class="content">
      <div class="eyebrow"><span class="rank">#${i + 1}</span><span>/</span><span>discover</span>${hot ? '<span>/</span><span class="heat">🔥 rising</span>' : ''}</div>
      <div class="head">
        ${r.avatar ? `<img src="${esc(r.avatar)}" alt="" onerror="this.remove()">` : ''}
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
  const data = await fetch('/api/feed?' + q).then((r) => r.json()).catch(() => null);
  if (!data || !data.repos || !data.repos.length) {
    feed.innerHTML = `<section class="card"><div class="content"><h2 class="repo">Nothing here</h2><p class="desc">No repos matched. Try clearing filters, or check the server / GitHub token.</p></div></section>`;
    return;
  }
  loggedIn = data.loggedIn; syncAuth();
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

feed.addEventListener('click', (e) => {
  const topic = e.target.closest('[data-topic]');
  if (topic) return applyTopic(topic.dataset.topic);
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const r = repoByName.get(b.closest('.card').dataset.repo);
  if (!r) return;
  ({ star: () => toggleStar(r, b), save: () => toggleSave(r, b), readme: () => openReadme(r.full_name), share: () => shareRepo(r) }[b.dataset.act]?.());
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

async function openReadme(repo) {
  openSheet(`<h3>${esc(repo.split('/')[1])}</h3><div class="sub">${esc(repo)} · readme</div><p class="empty">Loading…</p>`);
  const res = await fetch(`/api/readme?repo=${encodeURIComponent(repo)}`);
  const pre = document.createElement('pre');
  pre.textContent = res.ok ? (await res.json()).text : 'README unavailable for this repo.';
  const body = sheetContent.querySelector('p'); if (body) body.replaceWith(pre);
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
  if (un) { saved.delete(un.dataset.unsave); persistSaved(); openSaved(); }
});

// "Your Stack" (PRD §8) — from real GitHub stars
async function openStack() {
  if (!loggedIn) { toast('Connect GitHub to build your stack'); return void setTimeout(() => (location.href = '/auth/login'), 700); }
  openSheet('<h3>Your Stack</h3><div class="sub">reading your starred repos…</div>');
  const d = await fetch('/api/stack').then((r) => r.json()).catch(() => null);
  if (!d || d.error) return setSheet('<h3>Your Stack</h3><p class="empty">Couldn\'t load your stars — try reconnecting GitHub.</p>');
  const top = d.languages.slice(0, 8), max = top[0] ? top[0][1] : 1, topLang = top[0] ? top[0][0] : '—';
  const bars = top.map(([lang, n]) =>
    `<div class="bar-row"><div class="top"><span>${esc(lang)}</span><span>${n}</span></div><div class="track"><div class="fill" style="width:${Math.round((n / max) * 100)}%;--bc:${langColor(lang)}"></div></div></div>`).join('');
  setSheet(`<h3>Your Stack</h3><div class="sub">${d.capped ? 'from your most recent 200 stars' : 'from all your stars'}</div>
    <div class="stat-hero"><span class="big">${d.total}</span><span class="cap">repos starred · mostly ${esc(topLang)}</span></div>
    ${bars || '<p class="empty">No languages yet — go star some repos.</p>'}
    <button class="btn-primary" id="shareStack" style="margin-top:20px">Share my stack</button>`);
  $('shareStack')?.addEventListener('click', () => shareStackImage(d));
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
function shareStackImage(d) {
  const cv = document.createElement('canvas'); cv.width = 1080; cv.height = 1080;
  const g = cv.getContext('2d');
  g.fillStyle = '#0d0b14'; g.fillRect(0, 0, 1080, 1080);
  g.fillStyle = '#ffc63d'; g.font = '700 66px "Clash Display", sans-serif'; g.fillText('My Stack', 80, 150);
  g.fillStyle = '#928da8'; g.font = '28px "JetBrains Mono", monospace'; g.fillText('via RepoScroll', 82, 196);
  g.fillStyle = '#f6f5fb'; g.font = '700 130px "Clash Display", sans-serif'; g.fillText(String(d.total), 80, 360);
  g.fillStyle = '#928da8'; g.font = '30px "JetBrains Mono", monospace'; g.fillText('repos starred', 84, 405);
  const top = d.languages.slice(0, 6), max = top[0] ? top[0][1] : 1; let y = 500;
  for (const [lang, n] of top) {
    g.fillStyle = langColor(lang); g.fillRect(80, y, Math.max(70, Math.round((n / max) * 780)), 46);
    g.fillStyle = '#f6f5fb'; g.font = '500 30px "JetBrains Mono", monospace'; g.fillText(`${lang}  ${n}`, 92, y + 33);
    y += 78;
  }
  cv.toBlob(async (blob) => {
    const file = new File([blob], 'reposcroll-stack.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], text: 'My open-source stack' }); return; } catch { /* cancelled */ } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'reposcroll-stack.png'; a.click(); toast('Stack image downloaded');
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
function syncAuth() { authBtn.textContent = loggedIn ? '✓ Connected' : 'Connect'; authBtn.classList.toggle('gold', loggedIn); }
authBtn.addEventListener('click', async () => {
  if (!loggedIn) return void (location.href = '/auth/login');
  await fetch('/auth/logout', { method: 'POST' }); location.reload();
});
savedBtn.addEventListener('click', openSaved);
stackBtn.addEventListener('click', openStack);
filterBtn.addEventListener('click', openFilter);
streakChip.addEventListener('click', openRecap);

// ---- init ----
(async function init() {
  reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  persistSaved();
  const streak = updateStreak();
  if (streak > 0) { streakChip.hidden = false; streakN.textContent = streak; }
  const me = await fetch('/api/me').then((r) => r.json()).catch(() => ({ loggedIn: false }));
  loggedIn = me.loggedIn; syncAuth();
  if (!maybeOnboard()) loadFeed();
})();
