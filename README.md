# OSWoS: Open Source Wall of Shame

Enter any GitHub username, scan their recent open-source pull requests, and get a **0–100** score and rank: **NPC**, **Tutorial Hell Resident**, **Professional Slop Master**, **Commit Farmer**, or **Actual Developer**.

## Stack

- **Web:** Vite + React 19 + TypeScript + React Router + Tailwind CSS v4 (8-bit theme)
- **API:** Hono + PostgreSQL
- **Worker:** BullMQ + Redis + GitHub GraphQL API + optional Jev / `pplx-decider-v1.3` judge
- **Tooling:** npm workspaces, oxlint, Prettier

## Quick Start

Prerequisites: **Node.js 22+** and **Docker**.

1. **Install dependencies:**

   ```bash
   npm install
   ```

2. **Create `.env` and add your GitHub token:**

   ```bash
   cp .env.example .env
   ```

   Create a fine-grained GitHub token (**Public repositories → Read-only**) at **GitHub → Settings → Developer settings → Personal access tokens** and set `GITHUB_TOKEN=...` in `.env`. All other local defaults in `.env.example` work out of the box with Docker.
   - _(Optional AI judge)_ Set `JEV_MODE=on` and `OPENROUTER_API_KEY=sk-or-...` (defaults to `perplexity/pplx-decider-v1.3:free`), or use `PERPLEXITY_API_KEY` (`pplx-decider-v1.3`).

3. **Start Postgres + Redis and apply migrations:**

   ```bash
   docker compose up -d
   npm run db:migrate
   ```

4. **Start the web app, API, and worker:**

   ```bash
   npm run dev:all
   ```

   Open **http://localhost:5173** and enter any GitHub username. _(If port `5432` is already used by a local Postgres install, point `DATABASE_URL` in `.env` at it and run `docker compose up -d redis` instead.)_

## How Scoring Works

The worker fetches up to **30** recent non-draft PRs outside repos the user owns or runs (`< 100` stars where they are an insider or self-merged) and scores them across 5 parts:

| Part             | Points | What it measures                                                                 |
| ---------------- | ------ | -------------------------------------------------------------------------------- |
| Merge rate       | 35     | Merged by someone else vs. closed (open PRs > 30 days count as half a rejection) |
| Reach & volume   | 20     | Distinct starred repos with merged PRs and total merged work                     |
| Code substance   | 20     | Lines changed (excluding lockfiles, build artifacts, and vendored files)         |
| PR hygiene       | 15     | Description quality (templates stripped), linked issues, and non-default titles  |
| Review reception | 10     | Final decisions from human reviewers (bots and self-reviews ignored)             |

Behavior flags (spam bursts, typo/docs-only farming, unmerged AI boilerplate) can cap the score. Profiles need at least 3 decided PRs to rank on the Wall of Shame.

### Optional AI Judge (`JEV_MODE`)

- `JEV_MODE=off` _(default)_: rules only.
- `JEV_MODE=shadow`: calls `pplx-decider-v1.3` per PR and caches answers in `pr_judgments`, without changing the displayed score.
- `JEV_MODE=on`: folds confident answers into substance, hygiene, review reception, and roasts (clamped to `±10` points from the rules score).

## Layout & Routes

```
apps/web        Vite + React frontend (http://localhost:5173)
apps/api        Hono API + Postgres + SQL migrations (http://localhost:3000)
apps/worker     BullMQ worker, GitHub GraphQL client, scorer, Jev judge
packages/shared Shared TypeScript types, tiers, and constants
```

| Path                          | Page                        |
| ----------------------------- | --------------------------- |
| `/`                           | GitHub username scan        |
| `/result/:platform/:username` | Score card + breakdown      |
| `/wall`                       | Wall of Shame leaderboard   |
| `/tiers`                      | Tier explanations & sprites |

## Commands

```bash
npm run dev:all        # start web, api, and worker together
npm run db:migrate     # apply SQL migrations
npm run db:rescore     # recompute scores from stored PRs (offline)
npm run db:rejudge     # re-run AI judge on stored PRs and rescore
npm run lint           # oxlint
npm run format:check   # Prettier check
npm run typecheck      # TypeScript check across all workspaces
npm test               # run API and worker tests
npm run build          # production build across all workspaces
```
