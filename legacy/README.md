# RepoScroll 🌀

A swipeable, full-screen discovery feed for GitHub repos — TikTok/Tinder UX for
open-source discovery, now with a **community layer**: a GitHub-connected profile
per builder, **one repo you own pushed into the shared feed per day**, **upvotes**
that feed a leaderboard, **following** builders (with a dedicated feed) and
**notifications**, plus an **Explore** surface for hot/new/top pushes and builder
search. Starring a repo in-app stars it on your **real GitHub account**.
([PRD](repo-doomscroll-prd.md))

Built the lazy way: **zero npm dependencies**, one Node stdlib server + one
vanilla HTML/JS page. No Next.js, no Tailwind, no Framer Motion, no Supabase, no
Redis. Persistence for community data uses Node 24's **built-in** `node:sqlite`
— a real database with no `npm install`.

## Run

```bash
node server.js
```

Requires **Node 24+** (for the built-in `node:sqlite` module). Open
http://localhost:3000. With no config it serves **sample repos** so you can
see the UI. For the live feed, starring, profiles, and pushing, add credentials:

```bash
cp .env.example .env      # then fill in the values (instructions inside)
node --env-file=.env server.js
```

## Self-check

```bash
node server.js --selftest
```

Round-trips the session-cookie encryption (raw token **and** the JSON identity
blob), checks the `owner/repo` input guard, the card normalizer, the taste-first
ranking blend (incl. HN-style **hot score** monotonicity), the community store
(daily-push limit, global dedupe, vote toggle, reputation, leaderboard, **follow
toggle + self-follow guard**, **notifications**, **builder search**), the
**rate-limit window** and **security headers**, and drives the real HTTP router
with mock requests — including push ownership/privacy rejection, the feed merge,
the Following feed, and the Explore sort/filter routes (no socket, network
stubbed, so it runs in restricted sandboxes on an in-memory DB).

## How the "real star" works

- Connect GitHub via OAuth (scope `public_repo`).
- The token is encrypted (AES-256-GCM) into an **httpOnly cookie** — never sent
  to the browser, no database.
- ⭐ → `PUT /user/starred/{owner}/{repo}`, un-star → `DELETE`, both proxied
  through the server. Star state per card comes from `GET /user/starred/...`
  checked once per feed load (client caches — no call per re-render).
- No shadow star counts: numbers are always GitHub's live values.

## Mapping to the PRD tech stack

| PRD | Here (ponytail) | Why |
|---|---|---|
| Framer Motion swipe | CSS `scroll-snap` | native, ~4 lines |
| Supabase (session/token) | encrypted httpOnly cookie (`crypto`) | no DB for one token |
| Supabase (community data) | built-in `node:sqlite` (`db.js`) | real DB, zero npm install |
| Redis cache | in-memory `Map` + 20-min TTL | one process, one pool |
| Next.js + React + Tailwind | Node `http` + vanilla JS/CSS | no build, no install |

## Community platform (profiles · daily push · upvotes · follows · discovery)

The only server-side state is **community data** — personal taste never leaves
the browser. `db.js` keeps five tables in `node:sqlite`: `users`, `submissions`,
`votes`, `follows`, and `notifications` (`RS_DB` overrides the path; the self-test
uses `:memory:`).

- **Identity.** The session cookie now carries an encrypted JSON blob
  (`{token, id, login, avatar, name}`) so the server knows *who* you are without a
  `/user` round-trip per request; a legacy raw-token cookie is still accepted.
- **Profile.** `GET /api/profile?login=` returns live GitHub data + the builder's
  pushes + **reputation** (Σ upvotes received) + counts + **platform follower/
  following counts** and whether you follow them. Omit `login` for yourself. The
  profile view also reuses **Your Stack** and a shareable card.
- **Daily push.** `GET /api/my-repos` lists your own **public** repos;
  `POST /api/push?repo=owner/name` verifies **ownership** (`owner.id === you` and
  not private), enforces **one push per UTC day** (`UNIQUE(user_id, day)`) and
  **one submission per repo globally** (`UNIQUE(full_name)`), then snapshots the
  card. A pushed repo enters everyone's feed with a **🚀 built by @you** badge, an
  upvote pill, and shows up on your profile and the leaderboard.
- **Upvotes.** `POST /api/vote?repo=owner/name` toggles an upvote
  (`UNIQUE(submission_id, voter_id)`); `GET /api/leaderboard` ranks the week's top
  submissions and top builders.
- **Follows.** `POST /api/follow?login=` toggles a follow edge (guards self-follow,
  members-only), returning live counts. A **For you / Following** segmented control
  drives `GET /api/feed?mode=following`, which returns only pushes from builders you
  follow — a pure signal, no trending fill-in.
- **Notifications.** An upvote on your push or a new follower creates a
  notification (repeats collapse onto one row; self-actions ignored). A bell with an
  unread badge opens the list; `GET /api/notifications` + mark-read on open.
- **Explore.** `GET /api/submissions?topic=&lang=&sort=hot|new|top` browses
  community pushes; `GET /api/builders?q=` searches on-platform builders by
  login/name (ranked by reputation, empty query browses all). The **Explore** sheet
  folds both in with topic chips that open a filtered feed.

## Personalization (PRD §7 — client-side, taste-first)

The feed learns from what you do, entirely in the browser (`localStorage`, no
tracking, no DB). `public/rank.js` is a pure scoring core shared by the browser
and the self-check:

- **Signals:** starring a repo weights its language/topics **+2**, saving weights
  its topics **+1**, and scrolling past a card you didn't touch counts as a skip
  (via `IntersectionObserver`); a language/topic skipped **≥2×** gets **−2**.
- **Wildcard injection:** every _N_ cards (tunable, default 6) an unfamiliar
  language is surfaced so the feed never becomes an echo chamber.
- **Taste-first blend:** each repo's final rank blends three normalized terms with
  personal taste dominant — `0.55·taste + 0.35·hot + 0.10·velocity`, where **hot**
  is an HN-style score (`votes / (ageHours + 2)^1.5`) that fuses upvotes and
  recency. For plain trending repos and voteless pushes the hot term is 0, so a feed
  with no hot submissions ranks exactly as before; the blend runs in the browser
  (taste weights never leave it).
- **Onboarding** seeds those weights up front; **Filter & tune** lets you pin a
  language/topic (server-side GitHub query) and set the wildcard cadence.

## Scope

**Phase 1 (MVP):** feed (GitHub Search, young + high-star), real star/unstar via
OAuth, correct star state on load, save-for-later, README bottom sheet, open on
GitHub, generated language-colored cards, velocity proxy.

**Phase 2:** client-side ranking + "feed learns" + wildcard injection (above),
discovery **streaks**, **weekly recap**, and **Your Stack** — a language
breakdown of your real GitHub stars (`/api/stack`), with a shareable card.

**Phase 3:** first-run **onboarding**, **language/topic filters**, **wildcard
tuning**, and **share** (Web Share API + canvas image, clipboard fallback).

**Phase 4 (community platform):** GitHub-connected **profiles** with reputation
and levels, **one owned repo pushed to the feed per day**, **upvotes** +
**leaderboard**, taste-first ranking blend, and server-side persistence via
built-in `node:sqlite`.

**Platform upgrade — Harden · Social · Discovery** (see
[UPGRADE_PLAN.md](UPGRADE_PLAN.md)):
- **Harden.** Refuse the default `SESSION_SECRET` in production (dev keeps a
  warning), an in-memory fixed-window **rate limiter** on `/api/push` + `/api/vote`
  (`429` + `Retry-After`), and **security headers** on every response (CSP with no
  inline scripts, `X-Frame-Options`, `nosniff`, `Referrer-Policy`, HSTS on HTTPS).
- **Social.** Follow/unfollow builders + platform counts, a **Following** feed tab,
  and a notification bell (upvotes on your pushes + new followers).
- **Discovery.** HN-style **hot score** in the taste-first blend, an **Explore**
  surface (hot/new/top pushes + builder search), and topic chips that open a
  filtered feed.

**Deliberately still skipped:**
- **Contributor avatars, true weekly star-velocity** (PRD §6) — each needs extra
  API calls per card / a star-history source; shown as avg-since-created for now.
- **Horizontal swipe-to-save/skip physics** — vertical scroll + double-tap-to-star
  + buttons cover the loop; add a gesture handler if the swipe feel matters.
