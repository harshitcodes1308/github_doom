'use strict';
// RepoScroll — zero-dependency Node server: static frontend + GitHub OAuth proxy.
// Run: node server.js   Self-check: node server.js --selftest
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
// Tests use an ephemeral in-memory DB so they never touch the real file.
if (process.argv.includes('--selftest') && !process.env.RS_DB) process.env.RS_DB = ':memory:';
const db = require('./db.js'); // built-in SQLite: users, submissions, votes (community data only)
const Rank = require('./public/rank.js'); // pure ranking core; server uses hotScore() for the "hot" sort

const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const CLIENT_ID = (process.env.GITHUB_CLIENT_ID || '').trim() || undefined;
const CLIENT_SECRET = (process.env.GITHUB_CLIENT_SECRET || '').trim(); // trim: stray quotes/spaces in .env break the token exchange
const APP_TOKEN = process.env.GITHUB_TOKEN; // optional: raises the public-feed rate limit
const DEFAULT_SECRET = 'dev-insecure-secret-change-me';
const SESSION_SECRET = process.env.SESSION_SECRET || DEFAULT_SECRET;
const IS_PROD = process.env.NODE_ENV === 'production';
const SCOPE = 'public_repo';
// In production a default/empty SESSION_SECRET makes every session cookie forgeable
// (the encryption key is public). Refuse to boot rather than run insecurely.
if (IS_PROD && SESSION_SECRET === DEFAULT_SECRET && !process.argv.includes('--selftest')) {
  console.error('FATAL: SESSION_SECRET must be set in production (the default key makes session cookies forgeable).');
  console.error('  Generate one:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  process.exit(1);
}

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
// The session cookie holds an encrypted JSON blob { t, id, login, avatar, name }
// so we know WHO the user is without hitting /user on every request. A legacy
// cookie (a plain token string) is still honored as a token-only session.
function sessionData(req) {
  const raw = decrypt(parseCookies(req).rs_session || '');
  if (!raw) return null;
  if (raw[0] === '{') { try { const o = JSON.parse(raw); if (o && o.t) return o; } catch { /* fall through */ } }
  return { t: raw };
}
const sessionToken = (req) => { const d = sessionData(req); return d ? d.t : null; };
const sessionUser = (req) => {
  const d = sessionData(req);
  return d && d.id ? { id: d.id, login: d.login, avatar: d.avatar, name: d.name } : null;
};

// --- GitHub REST helper (global fetch, Node 18+) ---
function gh(pathOrUrl, { method = 'GET', token, accept } = {}) {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `https://api.github.com${pathOrUrl}`;
  const headers = {
    Accept: accept || 'application/vnd.github+json',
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

// --- security headers (defense-in-depth; set once, merged into every writeHead) ---
// script-src 'self' => no inline scripts (index.html loads only external files, and
// the former inline img onerror handlers moved to one delegated listener in app.js).
// img/font/style stay open to https so external fonts + README images still render.
const CSP = [
  "default-src 'self'", "base-uri 'self'", "object-src 'none'", "frame-ancestors 'none'",
  "form-action 'self'", "script-src 'self'", "connect-src 'self'",
  "img-src 'self' data: https:", "font-src 'self' https:", "style-src 'self' 'unsafe-inline' https:",
].join('; ');
function setSecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (BASE_URL.startsWith('https')) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
}

// --- fixed-window rate limiter (in-memory Map, same spirit as the feed cache) ---
// Caps mutating endpoints per user so a single account can't hammer votes/pushes.
const rlHits = new Map(); // key -> { count, resetAt }
function rateLimit(key, max, windowMs, now = Date.now()) {
  const e = rlHits.get(key);
  if (!e || now >= e.resetAt) { rlHits.set(key, { count: 1, resetAt: now + windowMs }); return { ok: true, retryAfter: 0 }; }
  if (e.count >= max) return { ok: false, retryAfter: Math.ceil((e.resetAt - now) / 1000) };
  e.count++;
  return { ok: true, retryAfter: 0 };
}
// Reject + emit Retry-After when over budget; returns true if the request was blocked.
function limited(res, key, max, windowMs) {
  const r = rateLimit(key, max, windowMs);
  if (r.ok) return false;
  res.setHeader('Retry-After', String(r.retryAfter));
  sendJSON(res, 429, { error: 'rate_limited', retryAfter: r.retryAfter });
  return true;
}

async function handle(req, res) {
  setSecurityHeaders(res);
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
      // Identify the user once, at login: persist their profile and store an
      // identity-bearing session so later requests know who they are.
      let sess = { t: tok.access_token };
      try {
        const uRes = await gh('/user', { token: tok.access_token });
        if (uRes.ok) {
          const gu = await uRes.json();
          db.upsertUser({ id: gu.id, login: gu.login, name: gu.name, avatar: gu.avatar_url,
            bio: gu.bio, html_url: gu.html_url, followers: gu.followers, public_repos: gu.public_repos });
          sess = { t: tok.access_token, id: gu.id, login: gu.login, avatar: gu.avatar_url, name: gu.name };
        }
      } catch { /* keep the token-only session if /user is unreachable */ }
      setCookie(res, 'rs_session', encrypt(JSON.stringify(sess)), 30 * 86400);
      setCookie(res, 'rs_state', '', 0);
      res.writeHead(302, { Location: '/' });
      return res.end();
    }
    if (p === '/auth/logout' && req.method === 'POST') {
      setCookie(res, 'rs_session', '', 0);
      return sendJSON(res, 200, { ok: true });
    }

    // --- api ---
    if (p === '/api/me') {
      const u = sessionUser(req);
      return sendJSON(res, 200, { loggedIn: !!sessionToken(req), user: u, unread: u ? db.unreadCount(u.id) : 0 });
    }

    // the user's own PUBLIC repos, for the daily-push picker
    if (p === '/api/my-repos') {
      const token = sessionToken(req);
      if (!token) return sendJSON(res, 401, { error: 'not_connected' });
      const r = await gh('/user/repos?type=owner&sort=updated&per_page=100', { token });
      if (r.status === 401) { setCookie(res, 'rs_session', '', 0); return sendJSON(res, 401, { error: 'reauth' }); }
      if (!r.ok) return sendJSON(res, 502, { error: 'github', status: r.status });
      const arr = await r.json();
      const repos = (Array.isArray(arr) ? arr : [])
        .filter((x) => !x.private) // a public feed only surfaces public repos
        .map((x) => ({ full_name: x.full_name, name: x.name, description: x.description,
          language: x.language, stars: x.stargazers_count, pushed_days: daysAgo(x.pushed_at) }));
      const user = sessionUser(req);
      return sendJSON(res, 200, { repos, pushedToday: user ? !!db.submittedToday(user.id) : false });
    }

    // push ONE repo you own into the shared feed (max 1/user/day, unique globally)
    if (p === '/api/push' && req.method === 'POST') {
      const token = sessionToken(req);
      if (!token) return sendJSON(res, 401, { error: 'not_connected' });
      const user = sessionUser(req);
      if (!user) return sendJSON(res, 401, { error: 'reauth' }); // need identity to attribute the push
      if (limited(res, `push:${user.id}`, 20, 60000)) return; // 20/min: push hits GitHub
      const repo = url.searchParams.get('repo') || '';
      if (!validRepo(repo)) return sendJSON(res, 400, { error: 'bad_repo' });
      if (db.submittedToday(user.id)) return sendJSON(res, 429, { error: 'already_pushed_today' }); // cheap check first
      const r = await gh(`/repos/${repo}`, { token });
      if (r.status === 401) { setCookie(res, 'rs_session', '', 0); return sendJSON(res, 401, { error: 'reauth' }); }
      if (!r.ok) return sendJSON(res, 404, { error: 'repo_not_found' });
      const gr = await r.json();
      if (gr.private) return sendJSON(res, 403, { error: 'private_repo' });
      if (!gr.owner || gr.owner.id !== user.id) return sendJSON(res, 403, { error: 'not_owner' });
      const snap = card(gr);
      const ins = db.insertSubmission({ userId: user.id, fullName: gr.full_name, card: snap });
      if (!ins.ok) return sendJSON(res, ins.error === 'dup_repo' ? 409 : 429, { error: ins.error });
      return sendJSON(res, 200, { ok: true, submissionId: ins.id, card: snap });
    }

    // toggle an upvote on a community submission
    if (p === '/api/vote' && req.method === 'POST') {
      const token = sessionToken(req);
      if (!token) return sendJSON(res, 401, { error: 'not_connected' });
      const user = sessionUser(req);
      if (!user) return sendJSON(res, 401, { error: 'reauth' });
      if (limited(res, `vote:${user.id}`, 60, 60000)) return; // 60/min per user
      const repo = url.searchParams.get('repo') || '';
      if (!validRepo(repo)) return sendJSON(res, 400, { error: 'bad_repo' });
      const sub = db.submissionByName(repo);
      if (!sub) return sendJSON(res, 404, { error: 'not_a_submission' });
      const out = db.toggleVote(sub.id, user.id);
      // Tell the builder when someone upvotes their push (never on toggle-off,
      // and addNotification() drops self-votes).
      if (out.voted) db.addNotification({ userId: sub.user_id, type: 'upvote', actorId: user.id, submissionId: sub.id });
      return sendJSON(res, 200, { ok: true, ...out });
    }

    // follow / unfollow another on-platform builder (toggle, self-follow guarded)
    if (p === '/api/follow' && req.method === 'POST') {
      const token = sessionToken(req);
      if (!token) return sendJSON(res, 401, { error: 'not_connected' });
      const me = sessionUser(req);
      if (!me) return sendJSON(res, 401, { error: 'reauth' });
      if (limited(res, `follow:${me.id}`, 60, 60000)) return; // 60/min per user
      const login = url.searchParams.get('login') || '';
      if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return sendJSON(res, 400, { error: 'bad_login' });
      const target = db.getUserByLogin(login); // can only follow builders who've logged in here
      if (!target) return sendJSON(res, 404, { error: 'not_on_platform' });
      if (target.github_id === me.id) return sendJSON(res, 400, { error: 'cannot_follow_self' });
      const out = db.toggleFollow(me.id, target.github_id);
      if (out.following) db.addNotification({ userId: target.github_id, type: 'follow', actorId: me.id });
      return sendJSON(res, 200, { ok: true, ...out });
    }

    // a builder's public profile: live GitHub data + their pushes + reputation
    if (p === '/api/profile') {
      const token = sessionToken(req);
      const me = sessionUser(req);
      let login = url.searchParams.get('login') || '';
      if (login && !/^[A-Za-z0-9-]{1,39}$/.test(login)) return sendJSON(res, 400, { error: 'bad_login' });
      if (!login) { if (!me) return sendJSON(res, 401, { error: 'not_connected' }); login = me.login; }
      const r = await gh(`/users/${login}`, { token: token || APP_TOKEN });
      if (!r.ok) return sendJSON(res, r.status === 404 ? 404 : 502, { error: 'profile_unavailable' });
      const gu = await r.json();
      const local = db.getUser(gu.id); // null if they've never logged in here
      const fc = db.followCounts(gu.id);
      return sendJSON(res, 200, {
        isSelf: !!(me && me.id === gu.id),
        onPlatform: !!local,
        following: !!(me && local && db.isFollowing(me.id, gu.id)), // does the viewer follow them
        platformFollowers: fc.followers,
        platformFollowing: fc.following,
        profile: { id: gu.id, login: gu.login, name: gu.name, avatar: gu.avatar_url, bio: gu.bio,
          html_url: gu.html_url, followers: gu.followers, following: gu.following,
          public_repos: gu.public_repos, company: gu.company, location: gu.location,
          blog: gu.blog, created_at: gu.created_at },
        reputation: db.reputation(gu.id),
        pushedCount: db.pushedCount(gu.id),
        submissions: db.submissionsByUser(gu.id, me ? me.id : 0),
      });
    }

    // leaderboard: top submissions this week + top builders by reputation
    if (p === '/api/leaderboard') {
      return sendJSON(res, 200, { ...db.leaderboard({ sinceDays: 7, limit: 10 }), me: sessionUser(req) });
    }

    // Explore: browse community pushes by topic/language, sorted hot|new|top.
    // Public (no auth) — voterId only decorates the viewer's own upvote state.
    if (p === '/api/submissions') {
      const lang = url.searchParams.get('lang') || '';
      const topic = url.searchParams.get('topic') || '';
      const sort = url.searchParams.get('sort') || 'hot';
      if ((lang && !validQuery(lang)) || (topic && !validQuery(topic))) return sendJSON(res, 400, { error: 'bad_filter' });
      if (!['hot', 'new', 'top'].includes(sort)) return sendJSON(res, 400, { error: 'bad_sort' });
      const me = sessionUser(req);
      const lc = (s) => String(s || '').toLowerCase();
      const list = db.listSubmissions({ limit: 200, voterId: me ? me.id : 0 })
        .filter((r) => (!lang || lc(r.language) === lc(lang)) && (!topic || (r.topics || []).some((t) => lc(t) === lc(topic))));
      const now = Date.now();
      const hot = (r) => Rank.hotScore(r.votes, (now - r.submittedAtMs) / 3600000);
      if (sort === 'top') list.sort((a, b) => (b.votes - a.votes) || (b.submittedAtMs - a.submittedAtMs));
      else if (sort === 'hot') list.sort((a, b) => (hot(b) - hot(a)) || (b.submittedAtMs - a.submittedAtMs));
      // 'new' keeps listSubmissions' created_at DESC order
      return sendJSON(res, 200, { submissions: list.slice(0, 60), sort, lang, topic });
    }

    // Explore: search on-platform builders by login/name (empty q → browse all).
    if (p === '/api/builders') {
      const q = (url.searchParams.get('q') || '').trim();
      if (q.length > 40) return sendJSON(res, 400, { error: 'bad_query' });
      return sendJSON(res, 200, { builders: db.searchBuilders(q, 20), q });
    }

    // notifications: upvotes on your pushes + new followers (newest first)
    if (p === '/api/notifications' && req.method === 'GET') {
      const user = sessionUser(req);
      if (!user) return sendJSON(res, 401, { error: 'not_connected' });
      return sendJSON(res, 200, { notifications: db.listNotifications(user.id), unread: db.unreadCount(user.id) });
    }
    if (p === '/api/notifications/read' && req.method === 'POST') {
      const user = sessionUser(req);
      if (!user) return sendJSON(res, 401, { error: 'not_connected' });
      db.markAllRead(user.id);
      return sendJSON(res, 200, { ok: true });
    }

    if (p === '/api/feed') {
      const lang = url.searchParams.get('lang') || '';
      const topic = url.searchParams.get('topic') || '';
      const mode = url.searchParams.get('mode') || '';
      if ((lang && !validQuery(lang)) || (topic && !validQuery(topic))) return sendJSON(res, 400, { error: 'bad_filter' });
      const token = sessionToken(req);
      const user = sessionUser(req);
      const lc = (s) => String(s || '').toLowerCase();
      const passes = (r) => (!lang || lc(r.language) === lc(lang))
        && (!topic || (r.topics || []).some((t) => lc(t) === lc(topic)));

      // "Following" feed: only pushes from builders this user follows — no
      // trending fill-in, so it stays a pure signal of who they chose to follow.
      if (mode === 'following') {
        if (!user) return sendJSON(res, 401, { error: 'not_connected' });
        const subs = db.listSubmissionsFor(db.followingIds(user.id), { voterId: user.id, limit: 60 }).filter(passes);
        const starred = token ? await starredSet(subs.map((r) => r.full_name), token) : [];
        return sendJSON(res, 200, { repos: subs, fallback: false, loggedIn: !!token, starred, me: user, mode: 'following' });
      }

      let feed;
      try { feed = await getFeed(lang, topic); }
      catch (e) { feed = { repos: sampleFeed(), fallback: true }; }
      // Community submissions lead the pool, then GitHub trending fills in.
      // Dedupe by full_name (a submitted repo wins over its trending copy) and
      // apply the active lang/topic filter to submissions too. Client-side
      // rank.js then blends personal taste with the community signals below.
      const seen = new Set();
      const merged = [];
      for (const s of db.listSubmissions({ limit: 60, voterId: user ? user.id : 0 }))
        if (passes(s) && !seen.has(s.full_name)) { seen.add(s.full_name); merged.push(s); }
      for (const r of feed.repos)
        if (!seen.has(r.full_name)) { seen.add(r.full_name); merged.push(r); }
      const pool = merged.slice(0, 50); // bound the per-repo starred() calls below
      const starred = token ? await starredSet(pool.map((r) => r.full_name), token) : [];
      return sendJSON(res, 200, { repos: pool, fallback: !!feed.fallback, loggedIn: !!token, starred, me: user });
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
      // Ask GitHub to render the README to HTML (its own Markup pipeline, relative
      // links resolved) instead of shipping a markdown parser to the browser.
      const r = await gh(`/repos/${repo}/readme`, { token: sessionToken(req) || APP_TOKEN, accept: 'application/vnd.github.html+json' });
      if (!r.ok) return sendJSON(res, r.status, { error: 'readme_unavailable' });
      const html = await r.text();
      return sendJSON(res, 200, { html });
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

  // identity session: encrypted JSON blob; legacy plain-token cookie still works
  const jarFor = (v) => ({ headers: { cookie: 'rs_session=' + encodeURIComponent(encrypt(v)) } });
  const idBlob = { t: 'gho_x', id: 42, login: 'ada', avatar: 'a.png', name: 'Ada' };
  assert.strictEqual(sessionToken(jarFor(JSON.stringify(idBlob))), 'gho_x', 'sessionToken from JSON cookie');
  assert.deepStrictEqual(sessionUser(jarFor(JSON.stringify(idBlob))),
    { id: 42, login: 'ada', avatar: 'a.png', name: 'Ada' }, 'sessionUser from JSON cookie');
  assert.strictEqual(sessionToken(jarFor('gho_legacy')), 'gho_legacy', 'legacy token cookie still yields a token');
  assert.strictEqual(sessionUser(jarFor('gho_legacy')), null, 'legacy token cookie has no identity');

  // rate limiter: fixed window, deterministic with an injected clock
  const rlNow = 5_000_000;
  assert.ok(rateLimit('t:selftest', 2, 1000, rlNow).ok, 'rate limit: 1st call ok');
  assert.ok(rateLimit('t:selftest', 2, 1000, rlNow).ok, 'rate limit: 2nd call ok');
  assert.ok(!rateLimit('t:selftest', 2, 1000, rlNow).ok, 'rate limit: 3rd call blocked in-window');
  assert.strictEqual(rateLimit('t:selftest', 2, 1000, rlNow).retryAfter, 1, 'rate limit: reports retryAfter seconds');
  assert.ok(rateLimit('t:selftest', 2, 1000, rlNow + 1001).ok, 'rate limit: window resets after it elapses');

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

  // taste-first blend: personal taste is the dominant term...
  const nowT = 1_000_000_000_000;
  const blendPool = [
    { full_name: 'x/plain', language: 'Go', topics: [] },
    { full_name: 'x/love', language: 'Rust', topics: [] },
  ];
  assert.strictEqual(Rank.rankRepos(blendPool, { langWeight: { Rust: 2 } }, { now: nowT })[0].full_name,
    'x/love', 'blend: preferred language leads');
  assert.ok(Rank.finalScore({ language: 'Rust', topics: [] }, { langWeight: { Rust: 2 } }, nowT)
    > Rank.finalScore({ language: 'Go', topics: [] }, {}, nowT), 'blend: taste raises the final score');
  // ...but a fresh, upvoted submission beats a stale, voteless one of equal taste
  const subPool = [
    { full_name: 's/stale', submission: true, submittedAtMs: nowT - 6 * 86400000, votes: 0, topics: [] },
    { full_name: 's/hot', submission: true, submittedAtMs: nowT - 3600000, votes: 40, topics: [] },
  ];
  assert.strictEqual(Rank.rankRepos(subPool, {}, { now: nowT })[0].full_name,
    's/hot', 'blend: fresh high-vote submission ranks first');
  // HN-style hot score (Phase 3): monotonic ↑ in votes, ↓ in age; 0 without votes
  assert.ok(Rank.hotScore(20, 5) > Rank.hotScore(10, 5), 'hot: more votes ranks hotter');
  assert.ok(Rank.hotScore(10, 1) > Rank.hotScore(10, 48), 'hot: newer ranks hotter than older');
  assert.strictEqual(Rank.hotScore(0, 3), 0, 'hot: no votes scores zero');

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
    assert.ok(/script-src 'self'/.test(r.getHeader('Content-Security-Policy') || '')
      && r.getHeader('X-Frame-Options') === 'DENY'
      && r.getHeader('X-Content-Type-Options') === 'nosniff', 'security headers set on responses');
    r = await route('GET', '/api/me');
    assert.deepStrictEqual(JSON.parse(r.body), { loggedIn: false, user: null, unread: 0 }, 'GET /api/me logged out');
    r = await route('GET', '/api/me', cookie(t));
    { const me = JSON.parse(r.body); assert.ok(me.loggedIn === true && me.user === null, 'legacy token cookie -> loggedIn, no identity'); }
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

    // ---- community: persistence layer (pure db.js, no network) ---------------
    db.upsertUser({ id: 1, login: 'ada' });
    db.upsertUser({ id: 2, login: 'lin' });
    const snap = { full_name: 'ada/one', name: 'one', language: 'Rust', topics: [], stars: 10 };
    assert.ok(db.insertSubmission({ userId: 1, fullName: 'ada/one', card: snap }).ok, 'first push accepted');
    assert.strictEqual(db.insertSubmission({ userId: 1, fullName: 'ada/two', card: { ...snap, full_name: 'ada/two' } }).error,
      'already_pushed_today', 'daily limit: 2nd push same day rejected');
    assert.strictEqual(db.insertSubmission({ userId: 2, fullName: 'ada/one', card: snap }).error,
      'dup_repo', 'global dedupe: repo already submitted');
    const seeded = db.submissionByName('ada/one');
    assert.deepStrictEqual(db.toggleVote(seeded.id, 2), { voted: true, votes: 1 }, 'vote adds');
    assert.deepStrictEqual(db.toggleVote(seeded.id, 3), { voted: true, votes: 2 }, 'second voter counts');
    assert.deepStrictEqual(db.toggleVote(seeded.id, 2), { voted: false, votes: 1 }, 'toggle off is idempotent');
    assert.strictEqual(db.reputation(1), 1, 'reputation = upvotes received');
    assert.strictEqual(db.pushedCount(1), 1, 'pushed count');
    { const lb = db.leaderboard();
      assert.ok(lb.topSubmissions[0].full_name === 'ada/one' && lb.topBuilders[0].login === 'ada', 'leaderboard shape'); }

    // ---- community: follows + notifications (pure db.js) ---------------------
    assert.deepStrictEqual(db.toggleFollow(2, 1), { following: true, followers: 1 }, 'follow adds an edge');
    assert.ok(db.isFollowing(2, 1) && !db.isFollowing(1, 2), 'isFollowing is directional');
    assert.deepStrictEqual(db.followCounts(1), { followers: 1, following: 0 }, 'follow counts (followee side)');
    assert.deepStrictEqual(db.followingIds(2), [1], 'followingIds lists who you follow');
    assert.deepStrictEqual(db.toggleFollow(2, 1), { following: false, followers: 0 }, 'toggle unfollows');
    db.toggleFollow(2, 1); // lin follows ada, who pushed ada/one earlier
    { const ff = db.listSubmissionsFor(db.followingIds(2), { voterId: 2 });
      assert.ok(ff.length === 1 && ff[0].full_name === 'ada/one', 'following feed = pushes from followed builders'); }
    assert.deepStrictEqual(db.listSubmissionsFor([], {}), [], 'following feed empty when you follow no one');
    db.addNotification({ userId: 1, type: 'upvote', actorId: 2, submissionId: seeded.id });
    db.addNotification({ userId: 1, type: 'follow', actorId: 2 });
    db.addNotification({ userId: 1, type: 'upvote', actorId: 1, submissionId: seeded.id }); // self-action ignored
    assert.strictEqual(db.unreadCount(1), 2, 'two distinct notifications, self-action ignored');
    assert.ok(db.listNotifications(1).length === 2, 'notifications list every unread event');
    db.addNotification({ userId: 1, type: 'upvote', actorId: 2, submissionId: seeded.id }); // repeat
    assert.strictEqual(db.unreadCount(1), 2, 'repeat notification collapses onto one row');
    assert.strictEqual(db.markAllRead(1), 2, 'markAllRead clears the unread ones');
    assert.strictEqual(db.unreadCount(1), 0, 'nothing unread after markAllRead');

    // ---- community: routes (network stubbed in-process; DB is :memory:) -------
    const realGh = gh;
    const idCookie = (u) => ({ cookie: 'rs_session=' + encodeURIComponent(
      encrypt(JSON.stringify({ t: 'tok', id: u.id, login: u.login, avatar: u.login + '.png', name: u.login }))) });
    const ghReturns = (repo) => { gh = async () => ({ ok: true, status: 200, json: async () => repo, text: async () => '' }); };
    db.upsertUser({ id: 500, login: 'router', avatar: 'r.png', name: 'Router' });
    const router = { id: 500, login: 'router' };

    // guards that never touch the network
    r = await route('POST', '/api/push?repo=router/app');
    assert.strictEqual(r.status, 401, 'push logged out -> 401');
    r = await route('POST', '/api/push?repo=noslash', idCookie(router));
    assert.ok(r.status === 400 && JSON.parse(r.body).error === 'bad_repo', 'push bad repo -> 400');
    r = await route('POST', '/api/vote?repo=nobody/here', idCookie(router));
    assert.ok(r.status === 404 && JSON.parse(r.body).error === 'not_a_submission', 'vote on non-submission -> 404');
    r = await route('GET', '/api/profile?login=bad*login');
    assert.strictEqual(r.status, 400, 'profile bad login -> 400');
    r = await route('GET', '/api/leaderboard');
    assert.ok(r.status === 200 && Array.isArray(JSON.parse(r.body).topBuilders), 'leaderboard -> 200 shape');

    const iso = new Date(nowT).toISOString();
    // ownership rejection: repo owned by a different github_id
    ghReturns({ full_name: 'someone/repo', private: false, name: 'repo', owner: { id: 999, login: 'someone', avatar_url: '' },
      description: '', language: 'C', stargazers_count: 1, forks_count: 0, pushed_at: iso, created_at: iso,
      html_url: '', clone_url: '', topics: [] });
    r = await route('POST', '/api/push?repo=someone/repo', idCookie(router));
    assert.ok(r.status === 403 && JSON.parse(r.body).error === 'not_owner', 'push not-owner -> 403');

    // private repo rejection (owned, but private)
    ghReturns({ full_name: 'router/secret', private: true, name: 'secret', owner: { id: 500 } });
    r = await route('POST', '/api/push?repo=router/secret', idCookie(router));
    assert.ok(r.status === 403 && JSON.parse(r.body).error === 'private_repo', 'push private -> 403');

    // successful push of an owned public repo
    ghReturns({ full_name: 'router/app', private: false, name: 'app', owner: { id: 500, login: 'router', avatar_url: 'r.png' },
      description: 'my app', language: 'TypeScript', stargazers_count: 12, forks_count: 1,
      pushed_at: iso, created_at: new Date(nowT - 30 * 86400000).toISOString(),
      html_url: 'https://github.com/router/app', clone_url: 'https://github.com/router/app.git', topics: ['web'] });
    r = await route('POST', '/api/push?repo=router/app', idCookie(router));
    assert.ok(r.status === 200 && JSON.parse(r.body).ok, 'push owned public repo -> 200');
    assert.ok(db.submissionByName('router/app'), 'submission persisted');

    // second push same day is blocked before the network call
    r = await route('POST', '/api/push?repo=router/other', idCookie(router));
    assert.ok(r.status === 429 && JSON.parse(r.body).error === 'already_pushed_today', 'second push same day -> 429');

    // vote route toggles on the real submission (no network)
    r = await route('POST', '/api/vote?repo=router/app', idCookie({ id: 1, login: 'ada' }));
    { const v = JSON.parse(r.body); assert.ok(r.status === 200 && v.voted === true && v.votes === 1, 'vote route adds'); }
    r = await route('POST', '/api/vote?repo=router/app', idCookie({ id: 1, login: 'ada' }));
    { const v = JSON.parse(r.body); assert.ok(v.voted === false && v.votes === 0, 'vote route toggles off'); }

    // ---- community: follow + notifications routes (no network) ----------------
    r = await route('POST', '/api/follow?login=router');
    assert.strictEqual(r.status, 401, 'follow logged out -> 401');
    r = await route('POST', '/api/follow?login=router', idCookie(router));
    assert.ok(r.status === 400 && JSON.parse(r.body).error === 'cannot_follow_self', 'cannot follow yourself');
    r = await route('POST', '/api/follow?login=ghost', idCookie(router));
    assert.ok(r.status === 404 && JSON.parse(r.body).error === 'not_on_platform', 'follow non-member -> 404');
    r = await route('POST', '/api/follow?login=router', idCookie({ id: 1, login: 'ada' }));
    { const f = JSON.parse(r.body); assert.ok(r.status === 200 && f.following === true && f.followers === 1, 'ada follows router'); }
    // router was upvoted by ada earlier (that notification persists past the toggle-off) and now followed
    r = await route('GET', '/api/notifications', idCookie(router));
    { const n = JSON.parse(r.body);
      assert.ok(n.unread === 2 && n.notifications.some((x) => x.type === 'follow') && n.notifications.some((x) => x.type === 'upvote'),
        'upvote + follow both notified the builder'); }
    r = await route('GET', '/api/me', idCookie(router));
    assert.strictEqual(JSON.parse(r.body).unread, 2, '/api/me carries the unread count');
    r = await route('GET', '/api/feed?mode=following', idCookie({ id: 1, login: 'ada' }));
    { const f = JSON.parse(r.body);
      assert.ok(f.mode === 'following' && f.repos.some((x) => x.full_name === 'router/app'), 'following feed shows followed builder pushes'); }
    r = await route('POST', '/api/notifications/read', idCookie(router));
    assert.ok(JSON.parse(r.body).ok, 'mark notifications read');
    r = await route('GET', '/api/notifications', idCookie(router));
    assert.strictEqual(JSON.parse(r.body).unread, 0, 'notifications read -> unread 0');
    r = await route('POST', '/api/follow?login=router', idCookie({ id: 1, login: 'ada' }));
    assert.ok(JSON.parse(r.body).following === false, 'follow toggles off');

    // ---- Phase 3: Explore — submissions browse/sort + builder search ----------
    // DB now holds ada/one (Rust, 1 vote) and router/app (TypeScript, topic web, 0 votes).
    r = await route('GET', '/api/submissions?sort=top');
    { const s = JSON.parse(r.body);
      assert.ok(r.status === 200 && s.sort === 'top' && s.submissions[0].full_name === 'ada/one', 'submissions top: most-upvoted first'); }
    r = await route('GET', '/api/submissions?sort=new');
    assert.strictEqual(JSON.parse(r.body).submissions[0].full_name, 'router/app', 'submissions new: most-recent first');
    r = await route('GET', '/api/submissions?sort=hot');
    assert.strictEqual(JSON.parse(r.body).submissions[0].full_name, 'ada/one', 'submissions hot: upvoted-and-fresh leads');
    r = await route('GET', '/api/submissions?lang=Rust');
    { const s = JSON.parse(r.body);
      assert.ok(s.submissions.length === 1 && s.submissions[0].full_name === 'ada/one', 'submissions lang filter'); }
    r = await route('GET', '/api/submissions?topic=web');
    { const s = JSON.parse(r.body);
      assert.ok(s.submissions.length === 1 && s.submissions[0].full_name === 'router/app', 'submissions topic filter'); }
    r = await route('GET', '/api/submissions?sort=sideways');
    assert.strictEqual(r.status, 400, 'submissions bad sort -> 400');
    r = await route('GET', '/api/submissions?lang=' + encodeURIComponent('x; drop'));
    assert.strictEqual(r.status, 400, 'submissions bad filter -> 400');

    // builder search: by login, by name (case-insensitive), browse-all reputation order
    r = await route('GET', '/api/builders?q=rout');
    { const b = JSON.parse(r.body);
      assert.ok(r.status === 200 && b.builders.some((x) => x.login === 'router'), 'builders search by login'); }
    r = await route('GET', '/api/builders?q=Router');
    assert.ok(JSON.parse(r.body).builders.some((x) => x.login === 'router'), 'builders search by name (case-insensitive)');
    r = await route('GET', '/api/builders');
    { const b = JSON.parse(r.body);
      assert.ok(b.builders.length >= 2 && b.builders[0].login === 'ada', 'builders browse: reputation-ranked (ada leads)'); }
    r = await route('GET', '/api/builders?q=' + 'x'.repeat(41));
    assert.strictEqual(r.status, 400, 'builders overlong query -> 400');

    gh = realGh; // restore before the feed test (which exercises the real fallback)
    r = await route('GET', '/api/feed'); // no cookie -> no starred() network call; submissions still merge
    { const f2 = JSON.parse(r.body);
      assert.ok(f2.repos.some((x) => x.full_name === 'router/app' && x.submission), 'feed merges the pushed repo as a community card'); }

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
  if (CLIENT_ID && SESSION_SECRET === DEFAULT_SECRET)
    console.log('  WARNING: set SESSION_SECRET — the default key makes session cookies forgeable.');
});
