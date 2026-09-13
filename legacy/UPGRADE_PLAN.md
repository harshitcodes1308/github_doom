# RepoScroll — 3-Phase Upgrade Plan

> **Status: all three phases shipped** ✅ — Harden · Social · Discovery are
> implemented, covered by `--selftest`, and verified in the browser preview.

**Where we are:** the community platform shipped — GitHub-connected profiles,
one-owned-repo-per-day push, upvotes + leaderboard, a taste-first ranking blend,
and server-side persistence on the built-in `node:sqlite` store (`db.js`). It runs
with **zero npm dependencies** (Node stdlib + vanilla JS).

**Where we're going:** three focused phases — each independently shippable, each
covered by the sandbox-safe `--selftest` and a live browser pass. One coherent
theme per phase: first make what we shipped safe, then give people a reason to
return, then make the feed smarter.

---

## Phase 1 — Harden what we shipped ✅

Responsible first step after a big feature: close the security gaps before adding
surface area.

- **Refuse the default session key in production.** With `NODE_ENV=production`, an
  unset/default `SESSION_SECRET` (which makes session cookies forgeable) aborts
  boot instead of warning. Dev keeps the warning.
- **Rate-limit mutating endpoints.** An in-memory fixed-window limiter (a `Map`,
  in the same spirit as the feed cache) caps `/api/push` and `/api/vote` per user;
  over-limit returns `429` + `Retry-After`.
- **Security headers on every response.** `Content-Security-Policy` (no inline
  scripts — inline `onerror` handlers are refactored to one delegated listener),
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy`, and `HSTS` when served over HTTPS.

## Phase 2 — Social loop (a reason to return) ✅

Turn a feed of strangers into a graph of builders you follow.

- **Follow / unfollow builders.** New `follows` table; `POST /api/follow?login=`
  toggles, guards self-follow, returns live counts. Profiles gain a Follow button
  and a platform-followers stat.
- **"Following" feed.** `GET /api/feed?mode=following` returns only pushes from
  builders you follow; a **For you / Following** segmented control drives it.
- **Notifications.** New `notifications` table; an upvote on your push or a new
  follower creates one. A bell (with unread badge) opens the list;
  `GET /api/notifications` + mark-read on open.

## Phase 3 — Smarter discovery ✅

Make the feed and the community browsable.

- **HN-style hot score.** `Rank.hotScore(votes, ageHours)` — `votes /
  (age + 2)^1.5` — replaces the separate votes/freshness terms in the taste-first
  blend and orders the community pool. Taste stays the dominant factor.
- **Browse / search builders.** `GET /api/builders?q=` searches on-platform
  builders by login/name, ranked by reputation.
- **Topic & language pages.** `GET /api/submissions?topic=&lang=&sort=hot|new|top`
  lists community pushes; an **Explore** surface (folded into the leaderboard
  sheet) exposes hot/new/top + builder search, and topic chips open a topic page.

---

## Testing & verification (every phase)

- **`node server.js --selftest`** — extended per phase (rate-limit window, security
  headers, follow toggle + self-follow guard, notification creation, `hotScore`
  monotonicity, builder search, submissions sort). Runs with no socket on an
  in-memory DB, so it passes in the restricted sandbox.
- **Live browser pass** via the preview tools: header presence, the follow/unfollow
  round-trip, Following feed, the notification bell, and Explore — console + network
  clean.
- **Persistence:** follows and notifications survive a server restart (SQLite).

## Non-goals (this pass)

Comments/threads, email/push notifications, admin moderation dashboards, and a
new OAuth scope — `public_repo` + the public GitHub profile still cover everything.
