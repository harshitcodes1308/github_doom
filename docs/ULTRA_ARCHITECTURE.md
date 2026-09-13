# ULTRA_ARCHITECTURE — GitHub Doom → production discovery network

> Status: living document. §1–§2 are the audit of the legacy app (now under `legacy/`).
> §3 onward is the target architecture, implemented incrementally on `main`.

Working title: **GitHub Doom** (RepoScroll internally). The product: *the fastest,
most addictive way to discover great open-source projects.* Every swipe teaches the
engine; a star in-app is a **real** GitHub star; the community (comments, builders,
pushes) is native to the platform, not scraped.

---

## 1. Legacy audit (what existed before the migration)

| Area | Legacy implementation | Verdict |
|---|---|---|
| Server | `server.js` — zero-dep Node `http`, single process | **replace** — not serverless |
| DB | `db.js` — `node:sqlite` file (users, submissions, votes, follows, notifications) | **migrate** → Postgres |
| Auth | GitHub OAuth; AES-GCM-encrypted identity blob in `rs_session` cookie; token inside cookie | **harden** → token encrypted at rest in DB, cookie holds opaque session id |
| Star | `PUT/DELETE /api/star` proxy to `/user/starred/{owner}/{repo}` | **keep behavior** |
| Feed | GitHub Search per request (20-min in-memory cache) + community submissions merged, ranked client-side (`public/rank.js`) | **replace** → local corpus + server-side multi-stage recommender |
| README | `/api/readme` proxy of GitHub-rendered HTML | **keep + sanitize server-side** |
| Community | daily push (owner-verified, 1/user/day, global dedupe), upvotes, follows, Following feed, notifications, Explore (hot/new/top, builder search), leaderboard | **port** + extend (comments, votes on comments, maintainer badges) |
| Personalization | client localStorage taste weights; wildcard injection; onboarding; streaks; weekly recap; "Your Stack" | **port concepts** → server-side taste profiles |
| Security | CSP (no inline scripts), XFO/nosniff/Referrer-Policy, HSTS, OAuth state cookie, fixed-window rate limiter, prod secret checks, input regex guards | **port all**, add CSRF origin checks + token-at-rest encryption |
| Tests | `--selftest` script (crypto, guards, ranking, DB, routes w/ mocked network) | **replace** → vitest + Playwright |

Incompatible with Vercel/serverless (hard blockers): in-memory feed cache + rate
limiter (per-instance), SQLite file, per-page-load GitHub Search (rate limits),
GitHub token in cookie (no revocation/rotation), client-side-only ranking (no
cross-user learning, no collaborative filtering).

Preserved ideas (good, kept): daily-push scarcity mechanic; HN-style hot score;
wildcard/serendipity injection; taste-first blend with normalized terms; "never
fake a star" OAuth proxy pattern; honest fallbacks; strict input guards; the
whole community data model.

## 2. Non-goals (explicit)

- No fake stars, comments, velocity, or engagement. Velocity only from **our own snapshots**.
- No scraping GitHub stargazers for recommendations — our own event graph is the learning source.
- No neural/learned ranker on day one — transparent, versioned scoring + the event
  data to train something better later.
- No rebrand, no 20 nav items, no LinkedIn-ification of profiles.

---

## 3. Target stack

| Layer | Choice | Why it earns its place |
|---|---|---|
| Framework | Next.js 16 App Router, React 19 | Vercel-native, RSC, route handlers as testable functions |
| Language | TypeScript strict | correctness at this complexity level |
| Styling | Tailwind CSS v4 | fast, consistent dark design system |
| Animation | `motion` (Framer Motion) | star burst, sheet transitions, card state |
| DB | PostgreSQL (Neon in prod) via **Drizzle ORM** | typed SQL, serverless-friendly |
| Local dev DB | `@electric-sql/pglite` (embedded Postgres, file-backed) | `npm run dev` with zero setup; `:memory:` in tests |
| Vector store | none initially (pgvector only if embeddings enabled later) | keyword/topic fallback must fully work |
| Cache/rate limit | Upstash Redis REST (optional env) else in-memory | graceful degradation; REST = no persistent connections |
| Cron | Vercel Cron → `/api/cron/*` (CRON_SECRET) | corpus ingestion, stat refresh, velocity |
| Validation | zod | every API boundary |
| Tests | vitest (unit+integration), Playwright (E2E) | |
| Markdown | GitHub-rendered README HTML + `sanitize-html` (server) | never trust remote HTML |
| Deps deliberately avoided | NextAuth, Redis client libs, SWR, state libs, drizzle-kit, CMS-anything | hand-rolled session/OAuth is smaller and auditable; TS migrations run on all 3 drivers |

### DB driver strategy (`src/server/db/index.ts`)

One `db` object, three possible drivers, chosen by env at boot:

1. `DATABASE_URL` containing `neon.tech` → `drizzle-orm/neon-http` (fetch-based; ideal on Vercel).
2. any other `DATABASE_URL` → `drizzle-orm/node-postgres` (Docker/Supabase/RDS).
3. no `DATABASE_URL` → PGlite at `.data/dev.db`, **auto-migrated + auto-seeded** (dev/tests).

Migrations are TypeScript modules exporting statement arrays (`src/db/migrations/`),
applied statement-by-statement — works identically on all drivers. No
interactive transactions in request paths (neon-http can't); use single
statements + `ON CONFLICT`.

## 4. Data model (Postgres)

Core (see `src/server/db/schema.ts` for ground truth):

- `users` — github identity, `is_admin`
- `accounts` — 1:1, **AES-256-GCM-encrypted** GitHub token (never in a cookie, never logged)
- `sessions` — opaque id ↔ user, expiry (cookie holds only this id)
- `repos` — normalized corpus: full_name (unique), owner, description, language, `topics[]`, `categories[]`, stars/forks/issues, quality_score, velocity_1h/24h/7d, last_refreshed_at, ingest_source, seed flag
- `repo_snapshots` — (repo_id, stars, forks, issues, taken_at); **the only source of velocity claims**
- `repo_submissions` — the daily push (user_id+day unique, repo_id unique, note)
- `events` — the learning signal: type (~25 kinds), user_id **or** client_id, session_id, repo_id, feed_type, position, request_id, candidate_source, experiment, metadata jsonb
- `user_repo_state` — per user×repo: saved/saved_at, not_interested, starred_via, impression/skip counters
- `follows`, `comments` (threaded, soft delete), `comment_votes`
- `notifications` — collapse-on-repeat like legacy
- `taste_profiles` — subject-keyed (`u:<id>` / `c:<client>`) long-term jsonb vector {language, topic, owner, category weights}
- `session_profiles` — same vector shape, per session_id, short TTL
- `recommendation_requests` — one row per feed page-load run: subject, feed_type, model_version, experiment, ordered candidates as jsonb (items are never queried independently — events carry request_id + repo_id for exposure analysis, so a separate `recommendation_items` table would be normalization for its own sake)
- `experiment_assignments` — stable subject×experiment → variant
- `reports` — moderation queue

## 5. The recommender (multi-stage, pure & tested)

All ranking logic lives in `src/server/reco/*` as **pure functions** over plain
data — unit-testable without a DB; the pipeline wires DB rows in.

```
feedRequest(subject, tab, session)
  → load long-term profile + build session profile from this session's events
  → blend (session weight rises with coherent recent interactions)
  → STAGE B: candidate pools (taste / topic / collaborative / social /
    trending / rising / fresh / community / continuation / serendipity),
    each item carrying {source, sourceScore, reason}
  → filter: seen, not-interested, blocked, ineligible
  → STAGE C: features (language/topic affinity, semantic(text) similarity,
    collaborative, social, quality, velocity/acceleration, freshness,
    engagement-per-impression, novelty, exploration value, penalties)
  → STAGE D: score = versioned weighted blend (RANKING_MODEL_VERSION=v1)
  → exploration injection (epsilon, per-subject adaptive, quality-gated)
  → STAGE E(design): diversity rerank (MMR-style greedy with language/topic/
    owner adjacency penalties; hard caps: no same repo, ≤2 same owner in a
    window, no 5-in-a-row same topic)
  → persist candidates on recommendation_requests; return page; cursor = index
```

- **Velocity** = computed only from `repo_snapshots` deltas (job: `/api/cron/velocity`).
- **Cold start (logged out)**: editorial trending/rising/diverse mix, session-adaptive via client_id events.
- **Cold start (first login)**: bootstrap taste from the user's recent GitHub stars (permissible `/user/starged` pages) — same call the legacy "Your Stack" made.
- **Anti-rich-get-richer**: exposure counters (impressions from events) feed an engagement-per-impression feature + Bayesian-smoothed distribution cap; popularity features are log-normalized.
- **Why am I seeing this**: every candidate carries a human reason; top feature weights rendered on demand.
- **Experiments**: deterministic hash bucketing; v1 weight tweaks + exploration-rate arms; metrics from events SQL (stars/saves per 100 impressions, quick-skip rate, small-repo discovery rate…).

## 6. Events (the fuel)

Client `EventTracker` (Impressions via IntersectionObserver ≥50% + dwell timing,
quick-skip detection, all actions) batches to `POST /api/events`
(zod-validated, `after()`-deferred writes, `sendBeacon` on hide). Logged-out users
get a `client_id` (localStorage) so even anonymous sessions personalize. No
fingerprinting beyond that; events carry no free-text except comment bodies (which
live in `comments`).

## 7. API surface (App Router route handlers)

Auth: `/api/auth/login|callback|logout` · Feed: `/api/feed?tab=foryou|rising|fresh|following&cursor=`
· Repo: `/api/repos/[full]/readme|comments|why` · Actions: `/api/star|save|push|follow|not-interested`
· Community: `/api/comments/[id]/vote`, `/api/notifications`, `/api/leaderboard`, `/api/builders`
· Discovery: `/api/explore`, `/api/search`, `/api/stack` · Ops: `/api/events`, `/api/health`, `/api/cron/{discover,refresh,velocity}`
· Dev/admin: `/api/admin/reco-debug`

All mutations: same-origin check + rate limited. Star mutations are idempotent
against GitHub, with optimistic UI + rollback client-side.

## 8. UI structure

- `/` feed: tabs (For You · Rising · Fresh · Following), scroll-snap vertical
  feed, keyboard (↑↓ S B C R G ?), right action rail, hero image w/ generated
  fallback, velocity/growth badges, why-chip, README bottom sheet (sanitized),
  comments sheet, double-tap star, long-press save.
- `/explore` rails (Rising Now, Fresh, Underrated, Most Saved, Most Discussed,
  Community Picks) · `/search` · `/u/[login]` builder profiles · `/saves` ·
  `/admin/recommender` + `/admin/admin/metrics`? → `/admin/metrics` (gated).
- Mobile: bottom nav, thumb rail, safe-areas; PWA manifest + shell-cache SW.
- Aesthetic: GitHub-dark restrained surfaces, language accent colors, motion
  communicates state, `prefers-reduced-motion` respected.

## 9. Security model

Ported from legacy (CSP, XFO, nosniff, Referrer-Policy, HSTS, OAuth state,
strict input guards, prod secret refusal) **plus**: token encrypted at rest;
opaque session cookie (HttpOnly/Secure/SameSite=Lax); origin checks on
mutations; sanitized README HTML; comment escaping + spam heuristics + rate
limits; per-user GitHub API budget caps; admin routes gated by
`ADMIN_LOGINS`; structured logs with secret redaction.

## 10. Migration sequence (incremental, app never broken)

1. ✅ Audit (this doc §1)
2. Scaffold Next 16 + TS strict + Tailwind + env validation + 3-driver DB + migrations (**this commit**)
3. Schema + seed + legacy-data import script
4. Auth parity (OAuth, sessions, star/unstar) with integration tests
5. Corpus + ingestion (bundled real-data seed, discovery job, snapshot refresher, velocity)
6. Events (client tracker + API)
7. Recommender core (pure fns + tests) + feed API + new feed UI
8. Comments, notifications, social, profiles, explore/search
9. Recommender debugger + experiments + metrics
10. Security pass, PWA, performance, Playwright E2E
11. Vercel config + README + .env.example; production build verified

Legacy app stays runnable at `legacy/` until parity is proven, then README points
at it as reference only.
