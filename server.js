'use strict';
// RepoScroll — zero-dependency Node server: static frontend + GitHub OAuth proxy.
// Run: node server.js   Self-check: node server.js --selftest
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const CLIENT_ID = (process.env.GITHUB_CLIENT_ID || '').trim() || undefined;
const CLIENT_SECRET = (process.env.GITHUB_CLIENT_SECRET || '').trim(); // trim: stray quotes/spaces in .env break the token exchange
const APP_TOKEN = process.env.GITHUB_TOKEN; // optional: raises the public-feed rate limit
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-insecure-secret-change-me';
const SCOPE = 'public_repo';

// --- session token: AES-256-GCM inside an httpOnly cookie (no DB needed) ---
const KEY = crypto.createHash('sha256').update(SESSION_SECRET).digest();
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}
function decrypt(b64) {
  try {
    const buf = Buffer.from(b64, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', KEY, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function setCookie(res, name, value, maxAge) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (maxAge != null) parts.push(`Max-Age=${maxAge}`);
  if (BASE_URL.startsWith('https')) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, parts.join('; ')) : parts.join('; '));
}
const sessionToken = (req) => decrypt(parseCookies(req).rs_session || '');

// --- GitHub REST helper (global fetch, Node 18+) ---
function gh(pathOrUrl, { method = 'GET', token } = {}) {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `https://api.github.com${pathOrUrl}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'RepoScroll',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(url, { method, headers });
}

// owner/repo only — blocks path traversal / SSRF into the GitHub URL
const validRepo = (s) => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s);
// language / topic filter values that go into the search query
const validQuery = (s) => /^[A-Za-z0-9+#.\- ]{1,30}$/.test(s);
const daysAgo = (iso) => Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);

function card(r) {
  const weeks = Math.max(1, (Date.now() - new Date(r.created_at).getTime()) / (7 * 86400000));
  return {
    full_name: r.full_name,
    name: r.name,
    owner: r.owner.login,
    avatar: r.owner.avatar_url,
    description: r.description,
    language: r.language,
    stars: r.stargazers_count,
    forks: r.forks_count,
    pushed_days: daysAgo(r.pushed_at),
    // ponytail: honest avg-since-creation, not a true weekly delta (needs star-history API)
    stars_per_week: Math.round(r.stargazers_count / weeks),
    url: r.html_url,
    clone_url: r.clone_url,
    topics: r.topics || [],
  };
}

// Fallback so the UI renders with no network/token (sandbox, offline dev).
const SAMPLE_RAW = [
  { full_name: 'ponytail/lazydev', name: 'lazydev', owner: { login: 'ponytail', avatar_url: '' }, description: 'The laziest solution that actually works.', language: 'TypeScript', stargazers_count: 4200, forks_count: 130, pushed_at: new Date(Date.now() - 2 * 86400000).toISOString(), created_at: new Date(Date.now() - 40 * 86400000).toISOString(), html_url: 'https://github.com/ponytail/lazydev', clone_url: 'https://github.com/ponytail/lazydev.git', topics: ['cli', 'dx'] },
  { full_name: 'acme/snapfeed', name: 'snapfeed', owner: { login: 'acme', avatar_url: '' }, description: 'Scroll-snap feed primitives, zero deps.', language: 'CSS', stargazers_count: 980, forks_count: 22, pushed_at: new Date(Date.now() - 5 * 86400000).toISOString(), created_at: new Date(Date.now() - 20 * 86400000).toISOString(), html_url: 'https://github.com/acme/snapfeed', clone_url: 'https://github.com/acme/snapfeed.git', topics: ['ui'] },
  { full_name: 'rustlang/rising', name: 'rising', owner: { login: 'rustlang', avatar_url: '' }, description: 'A young repo climbing fast. 🦀', language: 'Rust', stargazers_count: 15200, forks_count: 410, pushed_at: new Date(Date.now() - 1 * 86400000).toISOString(), created_at: new Date(Date.now() - 90 * 86400000).toISOString(), html_url: 'https://github.com/rustlang/rising', clone_url: 'https://github.com/rustlang/rising.git', topics: ['systems', 'wasm'] },
];
const sampleFeed = () => SAMPLE_RAW.map(card);

// in-memory feed cache keyed by filter (ponytail: a Map + timestamp, not Redis)
const FEED_TTL = 20 * 60 * 1000;
const feedCache = new Map();
async function getFeed(lang, topic) {
  const key = `${lang || ''}|${topic || ''}`;
  const hit = feedCache.get(key);
  if (hit && Date.now() - hit.at < FEED_TTL) return hit;
  const since = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10);
  let q = `created:>${since} stars:>25`;
  if (lang) q += ` language:${lang}`;
  if (topic) q += ` topic:${topic}`;
  const res = await gh(`/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=30`, { token: APP_TOKEN });
  if (!res.ok) throw new Error(`github search ${res.status}`);
  const json = await res.json();
  const entry = { at: Date.now(), repos: (json.items || []).map(card), fallback: false };
  feedCache.set(key, entry);
  return entry;
}

// Which of these repos has the user already starred? One call per repo, in parallel,
// once per feed load (client caches) — well under the 5000/hr budget for a 30-card feed.
async function starredSet(fullNames, token) {
  try {
    const hits = await Promise.all(
      fullNames.map((fn) => gh(`/user/starred/${fn}`, { token }).then((r) => (r.status === 204 ? fn : null)).catch(() => null))
    );
    return hits.filter(Boolean);
  } catch { return []; }
}

const sendJSON = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
function serveStatic(res, file, type) {
  fs.readFile(path.join(__dirname, 'public', file), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': type });
    res.end(buf);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, BASE_URL);
  const p = url.pathname;
  try {
    // --- static ---
    if (req.method === 'GET' && p === '/') return serveStatic(res, 'index.html', 'text/html; charset=utf-8');
    if (req.method === 'GET' && p === '/app.js') return serveStatic(res, 'app.js', 'text/javascript; charset=utf-8');
    if (req.method === 'GET' && p === '/rank.js') return serveStatic(res, 'rank.js', 'text/javascript; charset=utf-8');

    // --- auth ---
    if (p === '/auth/login') {
      if (!CLIENT_ID) return sendJSON(res, 500, { error: 'oauth_not_configured' });
      const state = crypto.randomBytes(16).toString('hex');
      setCookie(res, 'rs_state', state, 600);
      const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: `${BASE_URL}/auth/callback`, scope: SCOPE, state });
      res.writeHead(302, { Location: `https://github.com/login/oauth/authorize?${q}` });
      return res.end();
    }
    if (p === '/auth/callback') {
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (!code || !state || state !== parseCookies(req).rs_state) { res.writeHead(400); return res.end('Invalid OAuth state'); }
      const tokRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, code, redirect_uri: `${BASE_URL}/auth/callback` }),
      });
      const tok = await tokRes.json().catch(() => ({}));
      if (!tok.access_token) {
        // surface GitHub's real reason instead of a generic message
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        return res.end(`OAuth exchange failed: ${tok.error_description || tok.error || 'no access_token returned'}`);
      }
      setCookie(res, 'rs_session', encrypt(tok.access_token), 30 * 86400);
      setCookie(res, 'rs_state', '', 0);
      res.writeHead(302, { Location: '/' });
      return res.end();
    }
    if (p === '/auth/logout' && req.method === 'POST') {
      setCookie(res, 'rs_session', '', 0);
      return sendJSON(res, 200, { ok: true });
    }

    // --- api ---
    if (p === '/api/me') return sendJSON(res, 200, { loggedIn: !!sessionToken(req) });

    if (p === '/api/feed') {
      const lang = url.searchParams.get('lang') || '';
      const topic = url.searchParams.get('topic') || '';
      if ((lang && !validQuery(lang)) || (topic && !validQuery(topic))) return sendJSON(res, 400, { error: 'bad_filter' });
      let feed;
      try { feed = await getFeed(lang, topic); }
      catch (e) { feed = { repos: sampleFeed(), fallback: true }; }
      const token = sessionToken(req);
      const starred = token ? await starredSet(feed.repos.map((r) => r.full_name), token) : [];
      return sendJSON(res, 200, { repos: feed.repos, fallback: !!feed.fallback, loggedIn: !!token, starred });
    }

    // "Your Stack" (PRD §8): language breakdown of the user's real GitHub stars
    if (p === '/api/stack') {
      const token = sessionToken(req);
      if (!token) return sendJSON(res, 401, { error: 'not_connected' });
      const langs = {};
      let total = 0, capped = false;
      for (let page = 1; page <= 2; page++) { // cap at ~200 most-recent stars to stay cheap
        const r = await gh(`/user/starred?per_page=100&page=${page}`, { token });
        if (r.status === 401) { setCookie(res, 'rs_session', '', 0); return sendJSON(res, 401, { error: 'reauth' }); }
        if (!r.ok) break;
        const arr = await r.json();
        if (!Array.isArray(arr) || !arr.length) break;
        total += arr.length;
        for (const repo of arr) if (repo.language) langs[repo.language] = (langs[repo.language] || 0) + 1;
        if (arr.length < 100) break;
        if (page === 2) capped = true;
      }
      const languages = Object.entries(langs).sort((a, b) => b[1] - a[1]);
      return sendJSON(res, 200, { total, capped, languages });
    }

    if (p === '/api/readme') {
      const repo = url.searchParams.get('repo') || '';
      if (!validRepo(repo)) return sendJSON(res, 400, { error: 'bad_repo' });
      const r = await gh(`/repos/${repo}/readme`, { token: sessionToken(req) || APP_TOKEN });
      if (!r.ok) return sendJSON(res, r.status, { error: 'readme_unavailable' });
      const j = await r.json();
      return sendJSON(res, 200, { text: Buffer.from(j.content, 'base64').toString('utf8') });
    }

    if (p === '/api/star' && (req.method === 'PUT' || req.method === 'DELETE')) {
      const token = sessionToken(req);
      if (!token) return sendJSON(res, 401, { error: 'not_connected' });
      const repo = url.searchParams.get('repo') || '';
      if (!validRepo(repo)) return sendJSON(res, 400, { error: 'bad_repo' });
      const r = await gh(`/user/starred/${repo}`, { method: req.method, token });
      if (r.status === 401) { setCookie(res, 'rs_session', '', 0); return sendJSON(res, 401, { error: 'reauth' }); }
      if (r.status === 204) return sendJSON(res, 200, { ok: true, starred: req.method === 'PUT' });
      return sendJSON(res, 502, { error: 'github', status: r.status });
    }

    res.writeHead(404); res.end('Not found');
  } catch (e) {
    sendJSON(res, 500, { error: 'server', message: String(e && e.message || e) });
  }
}
const server = http.createServer(handle);

// --- runnable self-check for the non-trivial logic (crypto, validation, routing) ---
if (process.argv.includes('--selftest')) {
  const assert = require('assert');
  const t = 'gho_secret_token_ABC123';
  assert.strictEqual(decrypt(encrypt(t)), t, 'crypto round-trips');
  assert.strictEqual(decrypt('not-valid'), null, 'bad ciphertext -> null (no throw)');
  assert.notStrictEqual(encrypt(t), encrypt(t), 'random IV -> distinct ciphertext each call');
  assert.ok(validRepo('facebook/react') && validRepo('a-b_c.d/e.f'), 'accepts real repo names');
  ['../../etc/passwd', 'a/b/c', 'a b/c', 'noslash', 'a/', '/b', 'a/b?x'].forEach((bad) =>
    assert.ok(!validRepo(bad), `rejects "${bad}"`));
  const c = card(SAMPLE_RAW[0]);
  assert.ok(c.full_name === 'ponytail/lazydev' && c.stars_per_week > 0 && c.pushed_days >= 0, 'card normalizes');
  const jar = parseCookies({ headers: { cookie: 'rs_session=abc; rs_state=xyz' } });
  assert.ok(jar.rs_session === 'abc' && jar.rs_state === 'xyz', 'cookie parse');

  // ranking core (PRD §7) — pure, shared with the browser
  const Rank = require('./public/rank.js');
  const pool = [
    { full_name: 'a/ts', language: 'TypeScript', topics: [] },
    { full_name: 'b/rust', language: 'Rust', topics: ['cli'] },
    { full_name: 'c/go', language: 'Go', topics: [] },
  ];
  assert.strictEqual(Rank.rankRepos(pool, {}, {})[0].full_name, 'a/ts', 'no history keeps trending order');
  const rk = Rank.rankRepos(pool, { langWeight: { Rust: 2 } }, {});
  assert.strictEqual(rk[0].language, 'Rust', 'starred language ranks first');
  assert.strictEqual(rk.length, 3, 'ranking preserves every repo');

  // drive the real router with mock req/res — no socket (sandbox blocks listen)
  const mockRes = () => { let done; const p = new Promise((r) => (done = r)); const h = {};
    return { status: 0, body: '', done: p,
      setHeader: (k, v) => (h[k] = v), getHeader: (k) => h[k],
      writeHead(s) { this.status = s; return this; },
      end(b) { this.body = b == null ? '' : (Buffer.isBuffer(b) ? b.toString() : String(b)); done(this); } }; };
  const route = async (method, url, headers = {}) => {
    const res = mockRes();
    handle({ method, url, headers }, res);
    return Promise.race([res.done, new Promise((_, rej) => setTimeout(() => rej(new Error('route timeout: ' + url)), 8000))]);
  };
  const cookie = (tok) => ({ cookie: `rs_session=${encrypt(tok)}` });

  (async () => {
    let r = await route('GET', '/');
    assert.ok(r.status === 200 && r.body.includes('RepoScroll'), 'GET / serves the page');
    r = await route('GET', '/api/me');
    assert.deepStrictEqual(JSON.parse(r.body), { loggedIn: false }, 'GET /api/me logged out');
    r = await route('GET', '/api/me', cookie(t));
    assert.strictEqual(JSON.parse(r.body).loggedIn, true, 'GET /api/me with session -> loggedIn');
    r = await route('GET', '/api/feed'); // network blocked -> fallback sample
    const feed = JSON.parse(r.body);
    assert.ok(r.status === 200 && feed.fallback === true && feed.repos.length === 3, 'feed falls back offline');
    r = await route('PUT', '/api/star?repo=facebook/react');
    assert.ok(r.status === 401 && JSON.parse(r.body).error === 'not_connected', 'star logged out -> 401');
    r = await route('PUT', '/api/star?repo=../../etc/passwd', cookie(t));
    assert.ok(r.status === 400 && JSON.parse(r.body).error === 'bad_repo', 'star bad repo -> 400');
    r = await route('GET', '/api/stack');
    assert.ok(r.status === 401, 'stack needs login');
    r = await route('GET', '/api/feed?lang=' + encodeURIComponent('Rust; rm -rf'));
    assert.ok(r.status === 400 && JSON.parse(r.body).error === 'bad_filter', 'feed rejects unsafe filter');
    r = await route('GET', '/auth/login');
    assert.ok(r.status === 500 && JSON.parse(r.body).error === 'oauth_not_configured', 'login needs client id');
    r = await route('GET', '/nope');
    assert.strictEqual(r.status, 404, 'unknown route -> 404');
    console.log('selftest passed');
    process.exit(0);
  })().catch((e) => { console.error('selftest FAILED:', e.message); process.exit(1); });
  return;
}


// RS_SOCK lets it listen on a Unix socket (reverse-proxy deploys); default TCP port.
const SOCK = process.env.RS_SOCK;
if (SOCK && fs.existsSync(SOCK)) fs.unlinkSync(SOCK);
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use — another server is running there.`);
    console.error(`Free it and retry:  lsof -ti:${PORT} | xargs kill\n`);
  } else console.error('Server error:', e.message);
  process.exit(1);
});
server.listen(SOCK || PORT, () => {
  console.log(`RepoScroll on ${SOCK || BASE_URL}`);
  if (!CLIENT_ID) console.log('  (set GITHUB_CLIENT_ID/SECRET to enable starring — see README)');
  if (CLIENT_ID && SESSION_SECRET === 'dev-insecure-secret-change-me')
    console.log('  WARNING: set SESSION_SECRET — the default key makes session cookies forgeable.');
});
