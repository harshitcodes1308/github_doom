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
the card normalizer, the ranking core, and drives the real HTTP router with mock
requests (no socket — so it runs in restricted sandboxes).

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

## Personalization (PRD §7 — client-side)

The feed learns from what you do, entirely in the browser (`localStorage`, no
tracking, no DB). `public/rank.js` is a pure scoring core shared by the browser
and the self-check:

- **Signals:** starring a repo weights its language/topics **+2**, saving weights
  its topics **+1**, and scrolling past a card you didn't touch counts as a skip
  (via `IntersectionObserver`); a language/topic skipped **≥2×** gets **−2**.
- **Wildcard injection:** every _N_ cards (tunable, default 6) an unfamiliar
  language is surfaced so the feed never becomes an echo chamber.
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

**Deliberately still skipped:**
- **Contributor avatars, true weekly star-velocity** (PRD §6) — each needs extra
  API calls per card / a star-history source; shown as avg-since-created for now.
- **Horizontal swipe-to-save/skip physics** — vertical scroll + double-tap-to-star
  + buttons cover the loop; add a gesture handler if the swipe feel matters.
