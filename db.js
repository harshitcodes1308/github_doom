'use strict';
// RepoScroll persistence — Node 24's built-in SQLite (no npm dependency).
// Stores only COMMUNITY data (users, submissions, votes). Personal taste stays
// in the browser's localStorage and never touches this file.
//
//   const db = require('./db.js');   // opens RS_DB (file) or ':memory:' (tests)
//
// node:sqlite is experimental and prints one ExperimentalWarning on load; we
// filter exactly that line (below) so the console stays clean. No behavior change.

const _emitWarning = process.emitWarning.bind(process);
process.emitWarning = (warning, ...rest) => {
  const opt = rest[0];
  const type = typeof opt === 'string' ? opt : (opt && opt.type);
  if (type === 'ExperimentalWarning' && /SQLite/i.test(String(warning))) return;
  return _emitWarning(warning, ...rest);
};

const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.RS_DB || 'reposcroll.db';
const db = new DatabaseSync(DB_PATH);
// WAL = concurrent reads while writing; not applicable to in-memory test DBs.
if (DB_PATH !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    github_id    INTEGER PRIMARY KEY,
    login        TEXT NOT NULL,
    name         TEXT,
    avatar       TEXT,
    bio          TEXT,
    html_url     TEXT,
    followers    INTEGER DEFAULT 0,
    public_repos INTEGER DEFAULT 0,
    first_seen   INTEGER,
    last_active  INTEGER
  );
  CREATE TABLE IF NOT EXISTS submissions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(github_id),
    full_name  TEXT NOT NULL UNIQUE,          -- each repo submitted once, globally
    day        TEXT NOT NULL,                 -- UTC YYYY-MM-DD of the push
    created_at INTEGER NOT NULL,
    repo_json  TEXT NOT NULL,                 -- card() snapshot at push time
    UNIQUE(user_id, day)                      -- enforces 1 push per user per day
  );
  CREATE TABLE IF NOT EXISTS votes (
    submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    voter_id      INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    UNIQUE(submission_id, voter_id)           -- one upvote per person per repo
  );
  CREATE INDEX IF NOT EXISTS idx_votes_sub  ON votes(submission_id);
  CREATE INDEX IF NOT EXISTS idx_sub_time   ON submissions(created_at);
`);

const utcDay = (ts) => new Date(ts).toISOString().slice(0, 10);

// ---- users -------------------------------------------------------------------
const _upsertUser = db.prepare(`
  INSERT INTO users (github_id, login, name, avatar, bio, html_url, followers, public_repos, first_seen, last_active)
  VALUES (@id, @login, @name, @avatar, @bio, @html_url, @followers, @public_repos, @now, @now)
  ON CONFLICT(github_id) DO UPDATE SET
    login=excluded.login, name=excluded.name, avatar=excluded.avatar, bio=excluded.bio,
    html_url=excluded.html_url, followers=excluded.followers, public_repos=excluded.public_repos,
    last_active=excluded.last_active
`);
function upsertUser(u, now = Date.now()) {
  _upsertUser.run({
    id: u.id, login: u.login, name: u.name ?? null, avatar: u.avatar ?? null,
    bio: u.bio ?? null, html_url: u.html_url ?? null,
    followers: u.followers ?? 0, public_repos: u.public_repos ?? 0, now,
  });
  return getUser(u.id);
}
const _getUser = db.prepare('SELECT * FROM users WHERE github_id = ?');
const _getUserByLogin = db.prepare('SELECT * FROM users WHERE login = ? COLLATE NOCASE');
const getUser = (id) => _getUser.get(id) || null;
const getUserByLogin = (login) => _getUserByLogin.get(login) || null;

// ---- submissions -------------------------------------------------------------
const _subToday = db.prepare('SELECT * FROM submissions WHERE user_id = ? AND day = ?');
const _subByName = db.prepare('SELECT * FROM submissions WHERE full_name = ?');
const _insertSub = db.prepare(
  'INSERT INTO submissions (user_id, full_name, day, created_at, repo_json) VALUES (?, ?, ?, ?, ?)'
);
const submittedToday = (userId, now = Date.now()) => _subToday.get(userId, utcDay(now)) || null;
const submissionByName = (fullName) => _subByName.get(fullName) || null;

// Discriminated result so the route can map to the right HTTP status.
// Order matters: report the daily limit before the global-dedupe clash.
function insertSubmission({ userId, fullName, card }, now = Date.now()) {
  if (submittedToday(userId, now)) return { ok: false, error: 'already_pushed_today' };
  if (submissionByName(fullName)) return { ok: false, error: 'dup_repo' };
  try {
    const r = _insertSub.run(userId, fullName, utcDay(now), now, JSON.stringify(card));
    return { ok: true, id: Number(r.lastInsertRowid) };
  } catch (e) {
    // UNIQUE race between the checks above and the insert — re-derive the reason.
    if (submittedToday(userId, now)) return { ok: false, error: 'already_pushed_today' };
    return { ok: false, error: 'dup_repo' };
  }
}

// Feed / profile listing with vote count + whether `voterId` has upvoted.
const _listSubs = db.prepare(`
  SELECT s.id, s.full_name, s.created_at, s.repo_json,
         u.github_id AS uid, u.login, u.avatar, u.name,
         COUNT(v.voter_id) AS votes,
         MAX(CASE WHEN v.voter_id = ? THEN 1 ELSE 0 END) AS voted
  FROM submissions s
  JOIN users u ON u.github_id = s.user_id
  LEFT JOIN votes v ON v.submission_id = s.id
  GROUP BY s.id
  ORDER BY s.created_at DESC
  LIMIT ?
`);
const _subsByUser = db.prepare(`
  SELECT s.id, s.full_name, s.created_at, s.repo_json,
         u.github_id AS uid, u.login, u.avatar, u.name,
         COUNT(v.voter_id) AS votes,
         MAX(CASE WHEN v.voter_id = ? THEN 1 ELSE 0 END) AS voted
  FROM submissions s
  JOIN users u ON u.github_id = s.user_id
  LEFT JOIN votes v ON v.submission_id = s.id
  WHERE s.user_id = ?
  GROUP BY s.id
  ORDER BY s.created_at DESC
`);
// Shape a raw joined row into a community "card" the feed/profile can render.
function shapeSubmission(row) {
  let snap = {};
  try { snap = JSON.parse(row.repo_json) || {}; } catch { /* keep {} */ }
  return {
    ...snap,
    full_name: row.full_name,
    submission: true,
    submissionId: row.id,
    submittedBy: { id: row.uid, login: row.login, avatar: row.avatar, name: row.name },
    submittedAtMs: row.created_at,
    votes: row.votes || 0,
    voted: !!row.voted,
  };
}
const listSubmissions = ({ limit = 60, voterId = 0 } = {}) =>
  _listSubs.all(voterId, limit).map(shapeSubmission);
const submissionsByUser = (userId, voterId = 0) =>
  _subsByUser.all(voterId, userId).map(shapeSubmission);

// ---- votes -------------------------------------------------------------------
const _insertVote = db.prepare('INSERT INTO votes (submission_id, voter_id, created_at) VALUES (?, ?, ?)');
const _deleteVote = db.prepare('DELETE FROM votes WHERE submission_id = ? AND voter_id = ?');
const _countVotes = db.prepare('SELECT COUNT(*) AS n FROM votes WHERE submission_id = ?');
// Toggle: add the vote if absent, remove it if present. Returns the new state.
function toggleVote(submissionId, voterId, now = Date.now()) {
  const removed = _deleteVote.run(submissionId, voterId).changes > 0;
  if (!removed) _insertVote.run(submissionId, voterId, now);
  return { voted: !removed, votes: _countVotes.get(submissionId).n };
}

// ---- reputation + leaderboard ------------------------------------------------
const _reputation = db.prepare(`
  SELECT COUNT(v.voter_id) AS n FROM submissions s
  LEFT JOIN votes v ON v.submission_id = s.id WHERE s.user_id = ?
`);
const _pushedCount = db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE user_id = ?');
const reputation = (userId) => _reputation.get(userId).n || 0;
const pushedCount = (userId) => _pushedCount.get(userId).n || 0;

const _topSubs = db.prepare(`
  SELECT s.id, s.full_name, s.created_at, s.repo_json,
         u.github_id AS uid, u.login, u.avatar, u.name,
         COUNT(v.voter_id) AS votes, 0 AS voted
  FROM submissions s
  JOIN users u ON u.github_id = s.user_id
  LEFT JOIN votes v ON v.submission_id = s.id
  WHERE s.created_at >= ?
  GROUP BY s.id
  ORDER BY votes DESC, s.created_at DESC
  LIMIT ?
`);
const _topBuilders = db.prepare(`
  SELECT u.github_id AS id, u.login, u.avatar, u.name,
         COUNT(DISTINCT s.id) AS pushed,
         COUNT(v.voter_id)    AS reputation
  FROM users u
  JOIN submissions s ON s.user_id = u.github_id
  LEFT JOIN votes v  ON v.submission_id = s.id
  GROUP BY u.github_id
  HAVING pushed > 0
  ORDER BY reputation DESC, pushed DESC
  LIMIT ?
`);
function leaderboard({ sinceDays = 7, limit = 10, now = Date.now() } = {}) {
  const since = now - sinceDays * 86400000;
  return {
    topSubmissions: _topSubs.all(since, limit).map(shapeSubmission),
    topBuilders: _topBuilders.all(limit),
  };
}

module.exports = {
  db, utcDay,
  upsertUser, getUser, getUserByLogin,
  insertSubmission, submittedToday, submissionByName, listSubmissions, submissionsByUser,
  toggleVote,
  reputation, pushedCount, leaderboard,
};
