# PRD: RepoScroll — A Doomscrolling Feed for GitHub Repos

## 1. Overview
RepoScroll is a swipeable, full-screen discovery feed for GitHub repositories — TikTok/Tinder UX applied to open source discovery. Users scroll through trending and rising repos, and can star repos directly on their real GitHub account without leaving the feed.

**Problem:** GitHub's own trending page is static, unpersonalized, and boring. Discovery of good repos happens mostly through Twitter/Reddit luck.

**Solution:** An infinite, addictive, personalized feed where starring a repo in-app stars it on GitHub itself — zero friction, real signal.

## 2. Goals
- Make discovering new repos as addictive and effortless as scrolling Reels
- Every star given in-app = a real GitHub star on the origin repo (core seamless requirement)
- Build a feed that gets smarter the more you swipe

### Non-goals (v1)
- No commenting/discussion layer
- No custom ML ranking model (rule-based weighting only for v1)
- No monetization/sponsored cards in v1

## 3. Target User
Developers who browse GitHub trending/Twitter for repo discovery, hackathon builders, students exploring new stacks, OSS enthusiasts who like collecting/starring projects.

## 4. Core User Flow
1. User lands on feed → sees trending repo card immediately (no login required to browse)
2. User swipes/scrolls to next card
3. User taps ⭐ or double-taps card → prompted to connect GitHub (OAuth) if not connected → repo gets starred on their real GitHub account
4. Star button fills gold + micro animation confirms it synced to GitHub
5. Swipe right = save to in-app "Later" list; swipe left = skip (feed learns)

## 5. The Seamless Star Mechanic (Core Requirement)

This is the feature that makes the product real, not a toy. The in-app star must be a genuine GitHub star.

**How it works:**
- User connects GitHub via OAuth (scope: `public_repo`, which grants access to star/unstar repos on their behalf)
- Tapping ⭐ in RepoScroll calls GitHub's REST API: `PUT /user/starred/{owner}/{repo}` using the user's OAuth token
- Unstarring (un-tap) calls `DELETE /user/starred/{owner}/{repo}` — keeps it fully bidirectional and honest
- On load, RepoScroll checks `GET /user/starred/{owner}/{repo}` (or a batched check) to show correct star state per card, so a repo they've already starred shows as gold from the start
- No shadow/fake star count is kept in RepoScroll's own DB for display — the repo's real GitHub star count is always fetched live (or cached briefly), so numbers never diverge from reality
- Token stored server-side (encrypted), never exposed to client; all star/unstar calls proxied through RepoScroll's backend

**Edge cases to handle:**
- Rate limits: GitHub allows 5,000 authenticated requests/hour per user token — batch star-status checks, don't fire one per card render
- Revoked access: if OAuth token is invalidated, star button shows a reconnect prompt instead of silently failing
- Already-starred repos: don't double-call the API, just reflect true state

## 6. Card Design
- **Header:** repo name, owner avatar, language dot + name
- **Body:** repo banner/og-image if available, else auto-generated gradient card with description + top code snippet (syntax highlighted)
- **Stats overlay:** live star count, fork count, "active Xd ago", velocity badge ("🔥 +200 stars this week")
- **Social proof:** top 3-4 contributor avatars, bottom-left
- **Actions:** ⭐ Star (real GitHub star), 🔖 Save for later, 📖 Expand README (bottom sheet), ⋯ menu (Open in GitHub / Copy clone command / Share)

## 7. Feed Algorithm (v1, rule-based)
**Pool sources:**
- GitHub Trending (daily/weekly/monthly, all languages)
- "Rising velocity" repos — young repos (<6 months) gaining stars fast, pulled via GitHub Search API sorted by recent star growth

**Ranking weights:**
- +2 languages/topics user has starred before
- +1 topics user has saved (even if not starred)
- -2 topics user has skipped repeatedly
- Wildcard injection: 1 unfamiliar-language repo every 5-6 cards to avoid echo chamber

**Taste-first community blend (implemented):** each repo's final rank blends three
normalized (0..1) terms with personal taste dominant —
`0.55·taste + 0.35·hot + 0.10·velocity`. Taste is the rule-based score above;
**hot** is an HN-style score `votes / (ageHours + 2)^1.5` that fuses community
upvotes with recency; velocity is a star-velocity proxy. Plain trending repos and
voteless pushes have a zero hot term, so a feed with no hot submissions ranks
exactly as the v1 rules. The blend runs client-side, so personal taste weights
never leave the browser.

## 8. Gamification / Retention
- Daily discovery streak counter
- Weekly recap card: "You starred 12 repos this week, mostly Rust 🦀"
- "Your Stack" profile — auto-built from real GitHub stars over time, shareable
- **Daily push:** each builder can push **one repo they own** into the shared feed
  per day; it appears with a "🚀 built by @you" badge, on their profile, and on the leaderboard
- **Upvotes + leaderboard:** community upvotes on submissions drive a weekly
  leaderboard (top repos + top builders) and each builder's **reputation** (Σ upvotes received)
- **Builder levels:** reputation tiers (Newcomer → Legend) shown on the profile
- **Follows + Following feed:** follow builders (platform follower/following counts
  on the profile); a **For you / Following** control switches the feed to only
  pushes from builders you follow
- **Notifications:** a bell (with unread badge) surfaces upvotes on your pushes and
  new followers
- **Explore / discovery:** browse community pushes by topic/language sorted
  hot/new/top, and search builders by name — folded into the Explore sheet

## 9. Tech Stack
- **Frontend:** Next.js, Tailwind, Framer Motion (swipe physics)
- **Auth:** GitHub OAuth App (scope: `public_repo`)
- **Backend:** Next.js API routes / Node backend proxying all GitHub API calls
- **Data:** Supabase — stores saved/skip history, streaks, cached trending pool (NOT star counts, those stay live from GitHub)
- **Caching:** Redis or edge cache for trending pool refresh (every 15-30 min) to stay under GitHub API rate limits

> **As built (ponytail edition):** zero-npm — Node stdlib `http` + vanilla JS/CSS
> (no Next/Tailwind/Framer). Personal taste history stays client-side in
> `localStorage` (no tracking). Community data (users, submissions, votes, follows,
> notifications) persists in Node 24's built-in `node:sqlite` (`db.js`) instead of
> Supabase; the trending pool is cached in an in-memory `Map` instead of Redis; the
> session token + identity live in an encrypted httpOnly cookie. Hardening: the
> default session key is refused in production, `/api/push` + `/api/vote` are
> rate-limited, and every response carries security headers (CSP, `nosniff`,
> `X-Frame-Options`, `Referrer-Policy`, HSTS on HTTPS).

## 10. GitHub API Endpoints Used
| Purpose | Endpoint |
|---|---|
| OAuth login | `github.com/login/oauth/authorize` (scope: public_repo) |
| Star a repo | `PUT /user/starred/{owner}/{repo}` |
| Unstar a repo | `DELETE /user/starred/{owner}/{repo}` |
| Check star status | `GET /user/starred/{owner}/{repo}` |
| Trending pool | GitHub Search API (`/search/repositories`, sorted by stars, filtered by date range) since there's no official trending endpoint |
| Repo details | `GET /repos/{owner}/{repo}` |
| README preview | `GET /repos/{owner}/{repo}/readme` |
| Profile (self/other) | `GET /user`, `GET /users/{login}` |
| Owned repos (push picker) | `GET /user/repos?type=owner` |

## 11. Success Metrics
- Daily active swipers
- Stars-per-session (real GitHub stars given, not vanity in-app metric)
- 7-day retention / streak continuation rate
- Avg cards viewed per session

## 12. Roadmap
**Phase 1 (MVP):** Swipeable feed, GitHub trending pool, real star/unstar via OAuth, save/skip
**Phase 2:** Personalized ranking weights, weekly recap, streaks, "Your Stack" profile
**Phase 3:** Topic-based filtering/onboarding, wildcard tuning, share cards
**Phase 4 (community platform):** GitHub-connected profiles + reputation/levels, one-owned-repo-per-day push into the feed, upvotes + weekly leaderboard, taste-first ranking blend, server-side persistence (`node:sqlite`)
**Platform upgrade (Harden · Social · Discovery):** production session-key refusal + rate limiting + security headers; follow/unfollow + Following feed + notifications; HN-style hot score + Explore (hot/new/top pushes, builder search, topic pages). See [UPGRADE_PLAN.md](UPGRADE_PLAN.md)
**Later:** Sponsored/promoted repo slots, richer README rendering, team/org discovery mode
