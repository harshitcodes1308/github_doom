# GitHub Doom 🌀

**The fastest, most addictive way to discover great open-source projects.**

Doomscroll a vertical feed of GitHub repositories — TikTok-style — star them to
your **real GitHub account**, save, discuss, and follow builders. Underneath,
a multi-stage recommender learns from every swipe: what you star, what you
skip, how long you dwell. Within the same session, the feed adapts.

> The product is not a social network with GitHub attached.
> The product is *discovery*. Every swipe should teach the engine something.

---

## Quick start (zero setup)

```bash
npm install
npm run dev
```

Open http://localhost:3000. With no configuration you get:

- an **embedded Postgres** (PGlite) at `.data/dev.db` — auto-migrated and
  auto-seeded with a real curated corpus on first request,
- a working feed with For You / Rising / Fresh tabs, cursor pagination,
  exploration wildcards, and diversity reranking,
- search, Explore rails, README sheets.

Sign-in requires the OAuth vars below (starring is a **real** GitHub star and
therefore needs your account).

## Configuration

Copy [.env.example](.env.example) — every variable is documented there.

```bash
cp .env.example .env.local    # fill in what you need
```

| What | Vars | Required |
|---|---|---|
| GitHub OAuth (sign-in, real stars, daily push) | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | prod |
| Session + token-at-rest secrets | `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY` (32+ chars each) | prod |
| Postgres (Neon recommended on Vercel) | `DATABASE_URL` | prod |
| Corpus ingestion budget boost | `GITHUB_TOKEN` (no scopes needed) | optional |
| Serverless cache + rate limits | `UPSTASH_REDIS_REST_URL`/`_TOKEN` | optional |
| Cron auth | `CRON_SECRET` | prod |
| Recommender debugger access | `ADMIN_LOGINS=login1,login2` | optional |

**Production refuses to boot** without the mandatory secrets — a forgeable
session key or plaintext-able tokens are worse than a crash.

OAuth app settings: callback URL is `<APP_URL>/api/auth/callback`.

## Architecture

Read [docs/ULTRA_ARCHITECTURE.md](docs/ULTRA_ARCHITECTURE.md) for the full
audit + design. Short version:

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router), React 19, TypeScript strict |
| Styling / motion | Tailwind CSS v4, `motion` for state-communicating animation |
| DB | PostgreSQL via Drizzle ORM — Neon-http on Vercel, node-postgres elsewhere, **PGlite embedded for local dev** |
| Cache / rate limits | Upstash REST if configured, in-memory fallback |
| Cron | Vercel Cron → `/api/cron/discover` (discovery / tiered stat refresh / velocity) |
| Tests | Vitest (39 unit + integration tests on real embedded Postgres) |

### The recommender (multi-stage, transparent, versioned)

All ranking logic is pure, typed, and unit-tested (`src/server/reco/`):

```
taste profile (long-term ⊕ session, coherence-weighted blend)
  → STAGE B: candidate pools — taste · topic · collaborative (co-like matrix) ·
    social (followed builders) · trending · rising · fresh · community pushes ·
    session continuation · serendipity
  → filter seen / not-interested
  → STAGE C: normalized features (language/topic affinity, measured momentum,
    quality, freshness, engagement-per-impression, novelty, penalties)
  → STAGE D: weighted score — RANKING_MODEL_VERSION "v1" (src/server/reco/config.ts)
  → STAGE E: quality-gated epsilon exploration + MMR-style diversity rerank
  → persist ranked list → cursor pages (no duplicates, instant page 2+)
```

Product rules baked in:

- **Velocity is never invented.** Star velocity comes only from deltas between
  *our own recorded snapshots* (`repo_snapshots`), refreshed by cron with
  hot-repos-first tiering.
- **No scraping GitHub stargazers.** Collaborative signals come from our own
  event graph (users who star/save alike → candidate exchange).
- **Anti-rich-get-richer.** Popularity is log-normalized; repeated exposure
  decays scores; engagement-per-impression lets a 300-star repo out-rank a
  100k-star one when it earns it.
- **"Why am I seeing this?"** every card exposes its source + top features.
- **Real stars only.** Star = `PUT /user/starred/{owner}/{repo}` via the
  server-side, encrypted token. Optimistic UI with rollback; unstar exists;
  GitHub's response is the single source of truth.

### Events (the fuel)

Impressions, dwell, quick-skips, stars, saves, README opens/dwells, GitHub
click-throughs, comments, votes, not-interested — batched client-side and
delivered via `POST /api/events` (zod-validated, sendBeacon on page hide).
Anonymous sessions get a localStorage client id, so even logged-out scrolling
personalizes. No fingerprinting.

## Community

- **Comments** — threaded, votable, Top/New, maintainer badge, spam heuristics,
  rate limits, soft delete, report queue (moderation table).
- **Daily push** — one owned public repo per user per day (ownership verified
  live against GitHub), globally unique, quality-gated into the candidate pool.
- **Follows + notifications** — Following feed tab, collapse-on-repeat
  notifications for pushes/comments/follows.
- **Profiles** — developer-centric: pushes, platform followers, taste summary.
- **Explore** — Rising Now, Underrated (small + fast-growing + well-made, not
  merely "few stars"), Fresh, Most Saved, Most Discussed, Community Picks.
- **Recommender debugger** — `/admin/recommender` (ADMIN_LOGINS) shows every
  recorded request with per-candidate features and the "why".

## Development

```bash
npm run dev            # feed + auto-seeded embedded Postgres
npm test               # vitest — ranker, profiles, ingest, DB pipeline
npm run lint           # eslint (flat config, 0 warnings)
npm run typecheck      # tsc --noEmit (strict)
npm run build          # production build
npm run db:migrate     # apply migrations (external DBs)
npm run ingest         # run discovery + refresh + velocity locally
npm run import-legacy  # import the pre-migration SQLite community data
```

Scripts in `scripts/` talk to the same 3-driver DB layer; when using the local
PGlite database, stop `next dev` first (PGlite is single-process) — inside the
dev server the app seeds itself automatically.

## Deployment (Vercel)

1. Push to GitHub, import into Vercel.
2. Set env vars from the table above (`DATABASE_URL` → a Neon database).
3. `vercel.json` registers the cron jobs (discovery hourly, stats refresh
   every 30 min, velocity hourly). Set `CRON_SECRET`.
4. Add the OAuth callback URL (`https://<app>/api/auth/callback`) in your
   GitHub OAuth app.
5. Run migrations once against the production DB:
   `DATABASE_URL=... npm run db:migrate && DATABASE_URL=... npm run db:seed`
   (or let the first request bootstrap if you prefer the seed corpus).

## Legacy

The original zero-dependency Node/SQLite app (the audit subject) is preserved
runnable under [`legacy/`](legacy/) with its own README. The new app imports
its community data via `npm run import-legacy`.

## License

MIT
