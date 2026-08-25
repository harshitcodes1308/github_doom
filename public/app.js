'use strict';
// RepoScroll frontend — vanilla. Talks to the same-origin proxy in server.js.
const feedEl = document.getElementById('feed');
const authBtn = document.getElementById('authBtn');
const banner = document.getElementById('banner');
const sheet = document.getElementById('sheet');
const savedBtn = document.getElementById('savedBtn');
const savedCount = document.getElementById('savedCount');

let loggedIn = false;
const saved = new Set(JSON.parse(localStorage.getItem('rs_saved') || '[]'));
const persistSaved = () => { localStorage.setItem('rs_saved', JSON.stringify([...saved])); savedCount.textContent = saved.size; };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LANG_COLOR = { JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5', Rust: '#dea584', Go: '#00ADD8', Java: '#b07219', C: '#555', 'C++': '#f34b7d', Ruby: '#701516', Swift: '#F05138', Kotlin: '#A97BFF', CSS: '#563d7c', HTML: '#e34c26', Shell: '#89e051' };
function gradient(name) { // deterministic bg per repo — no image fetch
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const a = h % 360, b = (a + 40 + (h >> 8) % 80) % 360;
  return `linear-gradient(160deg, hsl(${a} 55% 22%), hsl(${b} 60% 12%))`;
}
const showBanner = (msg) => { banner.textContent = msg; banner.style.display = 'block'; };

function actionsHTML(r, starred) {
  const on = starred ? ' on' : '';
  const savedOn = saved.has(r.full_name) ? ' on' : '';
  return `
    <button class="action star${on}" data-act="star"><span class="ico">${starred ? '⭐' : '☆'}</span>Star</button>
    <button class="action save${savedOn}" data-act="save"><span class="ico">🔖</span>Save</button>
    <button class="action" data-act="readme"><span class="ico">📖</span>README</button>
    <a class="action" href="${esc(r.url)}" target="_blank" rel="noopener"><span class="ico">↗</span>Open</a>
    <button class="action" data-act="clone"><span class="ico">⧉</span>Clone</button>`;
}

function cardHTML(r, starred) {
  const dot = LANG_COLOR[r.language] || '#888';
  const active = r.pushed_days <= 0 ? 'today' : `${r.pushed_days}d ago`;
  return `<section class="card" data-repo="${esc(r.full_name)}" data-clone="${esc(r.clone_url)}">
    <div class="bg" style="background:${gradient(r.full_name)}"></div>
    <div class="head">
      <img src="${esc(r.avatar)}" alt="" onerror="this.style.visibility='hidden'">
      <div>
        <div class="repo">${esc(r.name)}</div>
        <div class="owner">${esc(r.owner)}</div>
      </div>
    </div>
    ${r.language ? `<div class="lang"><span class="dot" style="background:${dot}"></span>${esc(r.language)}</div>` : ''}
    <div class="desc">${esc(r.description) || '<span class="empty">No description.</span>'}</div>
    ${r.topics.length ? `<div class="topics">${r.topics.slice(0, 5).map((t) => `<span class="topic">${esc(t)}</span>`).join('')}</div>` : ''}
    <div class="stats">
      <div class="stat"><b>★ ${r.stars.toLocaleString()}</b><span>stars</span></div>
      <div class="stat"><b>⑂ ${r.forks.toLocaleString()}</b><span>forks</span></div>
      <div class="stat"><b>${active}</b><span>active</span></div>
      <div class="stat"><b class="velocity">🔥 ~${r.stars_per_week}/wk</b><span>avg since created</span></div>
    </div>
    <div class="actions">${actionsHTML(r, starred)}</div>
  </section>`;
}

async function star(cardEl, repo) {
  if (!loggedIn) { location.href = '/auth/login'; return; }
  const btn = cardEl.querySelector('.action.star');
  const wasOn = btn.classList.contains('on');
  const method = wasOn ? 'DELETE' : 'PUT';
  btn.classList.toggle('on'); // optimistic
  btn.querySelector('.ico').textContent = wasOn ? '☆' : '⭐';
  const res = await fetch(`/api/star?repo=${encodeURIComponent(repo)}`, { method });
  if (res.ok) return;
  btn.classList.toggle('on'); // revert
  btn.querySelector('.ico').textContent = wasOn ? '⭐' : '☆';
  const err = await res.json().catch(() => ({}));
  if (err.error === 'not_connected' || err.error === 'reauth') { showBanner('Reconnect GitHub to star.'); setTimeout(() => (location.href = '/auth/login'), 900); }
  else showBanner('Could not sync star to GitHub.');
}

function toggleSave(cardEl, repo) {
  const btn = cardEl.querySelector('.action.save');
  if (saved.has(repo)) saved.delete(repo); else saved.add(repo);
  btn.classList.toggle('on', saved.has(repo));
  persistSaved();
}

async function openReadme(repo) {
  document.getElementById('sheetTitle').textContent = repo;
  const body = document.getElementById('sheetBody');
  body.innerHTML = '<p class="empty">Loading…</p>';
  sheet.classList.add('open');
  const res = await fetch(`/api/readme?repo=${encodeURIComponent(repo)}`);
  const pre = document.createElement('pre');
  pre.textContent = res.ok ? (await res.json()).text : 'README unavailable.';
  body.replaceChildren(pre);
}

function openSaved() {
  document.getElementById('sheetTitle').textContent = `Saved (${saved.size})`;
  const body = document.getElementById('sheetBody');
  body.innerHTML = saved.size
    ? [...saved].map((fn) => `<div class="saved-item"><a href="https://github.com/${esc(fn)}" target="_blank" rel="noopener">${esc(fn)}</a></div>`).join('')
    : '<p class="empty">Nothing saved yet — hit 🔖 on a repo.</p>';
  sheet.classList.add('open');
}

// one delegated handler for every card action
feedEl.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const cardEl = el.closest('.card');
  const repo = cardEl.dataset.repo;
  if (el.dataset.act === 'star') star(cardEl, repo);
  else if (el.dataset.act === 'save') toggleSave(cardEl, repo);
  else if (el.dataset.act === 'readme') openReadme(repo);
  else if (el.dataset.act === 'clone') {
    navigator.clipboard?.writeText(`git clone ${cardEl.dataset.clone}`);
    showBanner('Clone command copied.');
  }
});
// double-tap / double-click the card to star (PRD gesture)
feedEl.addEventListener('dblclick', (e) => {
  const cardEl = e.target.closest('.card');
  if (cardEl && !e.target.closest('a')) star(cardEl, cardEl.dataset.repo);
});

sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.id === 'sheetClose') sheet.classList.remove('open'); });
savedBtn.addEventListener('click', openSaved);
authBtn.addEventListener('click', async () => {
  if (!loggedIn) return void (location.href = '/auth/login');
  await fetch('/auth/logout', { method: 'POST' });
  location.reload();
});

async function init() {
  persistSaved();
  const me = await fetch('/api/me').then((r) => r.json()).catch(() => ({ loggedIn: false }));
  loggedIn = me.loggedIn;
  authBtn.textContent = loggedIn ? '✓ Connected' : 'Connect GitHub';

  const data = await fetch('/api/feed').then((r) => r.json()).catch(() => null);
  if (!data || !data.repos.length) { feedEl.innerHTML = '<section class="card"><div class="desc">Feed unavailable. Check the server / GitHub token.</div></section>'; return; }
  const starred = new Set(data.starred || []);
  feedEl.innerHTML = data.repos.map((r) => cardHTML(r, starred.has(r.full_name))).join('');
  if (data.fallback) showBanner('Showing sample repos — set GITHUB_TOKEN or connect GitHub for the live feed.');
}
init();
