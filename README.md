# RepoScroll 🌀

A swipeable, full-screen discovery feed for GitHub repos — TikTok/Tinder UX for
open-source discovery. Starring a repo in-app stars it on your **real GitHub
account**. ([PRD](repo-doomscroll-prd.md))

Built the lazy way: **zero dependencies**, one Node stdlib server + one vanilla
HTML/JS page. No Next.js, no Tailwind, no Framer Motion, no Supabase, no Redis.

## Run

```bash
node server.js
```

Open http://localhost:3000. With no config it serves **sample repos** so you can
see the UI. For the live feed + starring, add credentials:

```bash
cp .env.example .env      # then fill in the values (instructions inside)
node --env-file=.env server.js
```

## Self-check

```bash
node server.js --selftest
```

Round-trips the session-cookie encryption, checks the `owner/repo` input guard,
and the card normalizer.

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
| Redis cache | in-memory `Map` + 20-min TTL | one process, one pool |
| Next.js + React + Tailwind | Node `http` + vanilla JS/CSS | no build, no install |

## Scope (PRD Phase 1 / MVP)

**Built:** feed (GitHub Search, young + high-star), real star/unstar via OAuth,
correct star state on load, save-for-later (localStorage), README bottom sheet,
open/copy-clone, generated gradient cards, velocity proxy.

**Skipped — add when you need it:**
- **Ranking / "feed learns" / wildcard injection** (PRD §7) — Phase 2. Feed is
  sorted by stars. Add weighting once there's swipe history to weight on.
- **Streaks, weekly recap, "Your Stack"** (PRD §8) — Phase 2.
- **Contributor avatars, true weekly star-velocity** (PRD §6) — each needs extra
  API calls per card / a star-history source; shown as avg-since-created for now.
- **Horizontal swipe-to-save/skip physics** — vertical scroll + buttons cover the
  loop; add a gesture handler if the swipe feel matters.
