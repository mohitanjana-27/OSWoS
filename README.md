# OSWoS: Open Source Wall of Shame

Paste a GitHub or LinkedIn profile and get a 0–100 score and a rank: **NPC**, **Tutorial Hell Resident**, **Professional Slop Master**, **Commit Farmer** or **Actual Developer**.

> Status: Type a GitHub username to queue a scan; PR scoring is implemented. GitHub sign-in is switched off but its code is kept. The Wall of Shame uses live data from `/api/wall` and shows each GitHub user's latest completed score.

## Stack

- [Vite](https://vite.dev) + React 19 + TypeScript
- Tailwind CSS v4 (`@tailwindcss/vite`), 8-bit theme with self-hosted Press Start 2P and VT323 (both SIL OFL)
- React Router (SPA mode)
- oxlint + Prettier

## Run Locally (Quick Start)

Prerequisites: **Node.js 22+**, **PostgreSQL 15+**, and **Docker** (for Redis).

1. **Install dependencies:**

   ```bash
   npm install
   ```

2. **Create `.env` and fill in your tokens:**

   ```bash
   cp .env.example .env
   ```

   Minimum values to set in `.env`:
   - `DATABASE_URL` (e.g. `postgres://localhost:5432/oswos`)
   - `BETTER_AUTH_SECRET` (`openssl rand -base64 32`)
   - `GITHUB_TOKEN` (a fine-grained GitHub token with **Public repositories → Read-only**)
   - _(Optional AI judge)_ `JEV_MODE=on` and `OPENROUTER_API_KEY=sk-or-...` (defaults to `perplexity/pplx-decider-v1.3:free`)

3. **Create the database, start Redis, and run migrations:**

   ```bash
   createdb oswos             # once, if the database doesn't exist yet
   docker compose up -d redis # starts Redis on 127.0.0.1:6380
   npm run db:migrate         # applies all SQL migrations
   ```

4. **Start the API, worker, and web app in 3 separate terminals:**

   ```bash
   npm run dev:api     # http://localhost:3000
   npm run dev:worker  # background PR scanner & scorer
   npm run dev         # http://localhost:5173
   ```

5. Open **http://localhost:5173** in your browser and enter any GitHub username.

### All Scripts

Prerequisites: **Node.js 22+**, **PostgreSQL 15+**, and **Docker** (for Redis).

1. **Install dependencies:**

   ```bash
   npm install
   ```

2. **Create `.env` and fill in your tokens:**

   ```bash
   cp .env.example .env
   ```

   Minimum values to set in `.env`:
   - `DATABASE_URL` (e.g. `postgres://localhost:5432/oswos`)
   - `BETTER_AUTH_SECRET` (`openssl rand -base64 32`)
   - `GITHUB_TOKEN` (a fine-grained GitHub token with **Public repositories → Read-only**)
   - _(Optional AI judge)_ `JEV_MODE=on` and `OPENROUTER_API_KEY=sk-or-...` (defaults to `perplexity/pplx-decider-v1.3:free`)

3. **Create the database, start Redis, and run migrations:**

   ```bash
   createdb oswos             # once, if the database doesn't exist yet
   docker compose up -d redis # starts Redis on 127.0.0.1:6380
   npm run db:migrate         # applies all SQL migrations
   ```

4. **Start the API, worker, and web app in 3 separate terminals:**

   ```bash
   npm run dev:api     # http://localhost:3000
   npm run dev:worker  # background PR scanner & scorer
   npm run dev         # http://localhost:5173
   ```

5. Open **http://localhost:5173** in your browser and enter any GitHub username.

### All Scripts

Run all commands from the repository root (npm workspaces):

```bash
npm run db:migrate     # apply SQL migrations in apps/api/migrations/
npm run db:rescore     # recompute outdated scores from stored PRs (after scoring changes)
npm run db:rejudge     # ask Jev about stored PRs without current answers, then re-score them
npm run jev:eval -- labels.json   # measure Jev's answers against hand labels; writes nothing
npm run dev            # starts apps/web on http://localhost:5173
npm run dev:api        # starts apps/api on http://localhost:3000
npm run dev:worker     # starts apps/worker
npm run build          # builds @oswos/shared, @oswos/api, @oswos/worker, and @oswos/web
npm run lint           # runs oxlint across the repo
npm run typecheck      # builds @oswos/shared and typechecks all workspaces
npm test               # runs tests across workspaces
npm run format         # formats with Prettier
npm run format:check   # checks Prettier formatting
```

## GitHub token for scans

Scans read public pull requests for whichever username is typed in, using one server-side token.

1. Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens**.
2. Create a token with **Public repositories (read-only)** access and no extra permissions.
3. Put it in `.env` as `GITHUB_TOKEN`. Only the worker reads it.

One username can be scanned `SCAN_DAILY_LIMIT` times per 24 hours, and one IP address can request
`SCAN_IP_HOURLY_LIMIT` scans per hour. Set `TRUST_PROXY=true` when the API sits behind a reverse proxy.

## Scoring

The worker scores the 30 most recent PRs a user opened in other people's projects
(`apps/worker/src/scorer*.ts`). It skips repos the user runs themselves (`apps/worker/src/contributions.ts`):
repos owned by their own account, and repos with fewer than 100 stars where GitHub lists them as an owner,
member or collaborator, or where they merged their own PR. Five parts add up to the score:

| Part             | Points | Based on                                                                                                                             |
| ---------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Merge rate       | 35     | PRs merged by someone else, against PRs closed unmerged. Open PRs older than 30 days count as half a rejection.                      |
| Reach & volume   | 20     | Repositories with a merged PR, weighted by stars, and the amount of merged work.                                                     |
| Code substance   | 20     | Lines changed, leaving out lockfiles and generated or vendored files. Small PRs count for less.                                      |
| PR hygiene       | 15     | Description length once template text is removed, linked issues, and titles other than GitHub's defaults such as "Update README.md". |
| Review reception | 10     | Each PR's outcome from human reviewers' final decisions. Bot reviews are ignored.                                                    |

Drafts are not judged, and PRs the author merged themselves don't count toward merge rate or reach. Small
samples are pulled toward a neutral value, so one perfect PR doesn't earn full marks.

Some patterns cap the score at the top of the tier they describe:

- Mostly tiny or docs-only PRs: Commit Farmer, 80.
- Many PRs to many different owners within 48 hours, mostly unmerged: Professional Slop Master, 60.
- Descriptions that credit an AI tool on PRs that were mostly not merged: Professional Slop Master, 60.

A profile is ranked and shown on the Wall once at least 3 of its PRs were merged by someone else, closed,
or left open for over 30 days.

When the rules change, bump `SCORING_VERSION` in `packages/shared/src/index.ts` and run
`npm run db:rescore`. It recomputes each profile's latest score from the PRs already stored, without
calling GitHub.

## Jev judging (optional)

The rules can't read text, so they measure descriptions by length and changes by line count. With
`JEV_MODE` set, the worker also asks Perplexity's [`pplx-decider-v1.3`](https://docs.perplexity.ai/docs/decisions/overview)
(or TypeSafe's Jev) model a few narrow questions about each PR (`apps/worker/src/judge.ts`) and folds the
answers into the score (`apps/worker/src/scorer-judgment.ts`):

| Question             | Changes                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------- |
| What kind of change  | Substance. Small typo, formatting, dependency or merge-only changes also count as tiny.      |
| Explains the change? | Lowers hygiene for descriptions that say little, whatever their length. Never raises it.     |
| Template only?       | Treats the description as empty.                                                             |
| Unsupported claims?  | Halves hygiene and counts toward the AI-boilerplate flag.                                    |
| Maintainer response  | Review reception for unmerged PRs. Maintainers calling PRs spam or AI-generated adds a flag. |
| Practice repository? | Leaves the PR out of reach and halves its substance.                                         |

Code stays in charge of everything it can check: merges, verdicts, ranking, line counts, stars and caps.
Only confident answers count. An answer may lower a measurement on its own, but raising one needs the
code's data to agree: a small PR counts as a real bug fix only if it links an issue and someone else
merged it. Whatever the answers say, the score moves at most 10 points from the rules-only score, and the
score card lists the evidence with links to the PRs.

- `JEV_MODE=off` (default): rules only. Nothing is sent to the Decisions API.
- `JEV_MODE=shadow`: answers are stored and the hybrid score is recorded in the score's metrics, but
  the rules-only score is shown. Use this to compare before switching on.
- `JEV_MODE=on`: the hybrid score is the score.

Each PR is one request of about 2–4k input tokens, sent 5 at a time before the database transaction opens.
Answers are stored in `pr_judgments`, so a PR is only asked about again when its text changes, and
`db:rescore` never calls Jev. If Jev fails, is slow (20 seconds per scan) or the daily token budget
(`JEV_DAILY_TOKEN_BUDGET`) runs out, the scan finishes and those PRs are scored by the rules. Run
`npm run db:rejudge` later to fill them in.

Before switching to `on`, label a few hundred stored PRs and run `npm run jev:eval -- labels.json` (format in
`apps/worker/src/jev-eval.ts`). It reports each question's accuracy, especially on the confident answers the
scorer uses. Bump `QUESTION_SET` in `judge.ts` whenever a question changes meaning, then run `db:rejudge`.

Turning judging on sends public PR text to the Decisions API (`OPENROUTER_API_KEY` with
`perplexity/pplx-decider-v1.3:free` on OpenRouter, or `PERPLEXITY_API_KEY` with `pplx-decider-v1.3` on
Perplexity): titles, descriptions, file names, repository descriptions and maintainers' comments. Bots'
and the author's own comments are left out.

## GitHub OAuth Setup

Sign-in is switched off in the web app, but the API still mounts Better Auth, so these values are still required.

1. Go to **GitHub → Settings → Developer settings → OAuth Apps → New OAuth App**.
2. Set:
   - **Homepage URL:** `http://localhost:5173` (or your production `WEB_ORIGIN`)
   - **Authorization callback URL:** `http://localhost:3000/api/auth/callback/github` (or `<BETTER_AUTH_URL>/api/auth/callback/github`)
3. Copy the **Client ID** and generate a **Client secret**.
4. Put them in `.env` as `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, along with a random `BETTER_AUTH_SECRET` (`openssl rand -base64 32`).
5. Run `npm run db:migrate` to create the Better Auth tables (`user`, `session`, `account`, `verification`).

Requested OAuth scopes:

- `read:user` — read-only access to the user's GitHub numeric ID and current username.
- `user:email` — read-only email access so Better Auth can store the required `user.email` column when a user's GitHub email is private.

## Layout

```
apps/
  web/                @oswos/web — Vite + React frontend
    src/
      main.tsx        router
      App.tsx         layout (navbar, outlet, footer)
      pages/          Home, Result, WallOfShame, Tiers, NotFound
      components/     ScoreCard, TierBadge, LeaderboardTable, Navbar, Footer
      context/        AuthContext, useAuth
      lib/auth.ts     auth API helpers (sign in, session, logout)
      lib/scans.ts    scan submission and status polling
      lib/tiers.ts    tier names, score ranges, colors
      lib/score.ts    getScore(profile): MOCK, swap for a real API call
      types.ts        re-exports shared types
  api/                @oswos/api — Hono API + Postgres
    src/
      app.ts          Hono app factory (GET /health)
      db.ts           pg Pool + health check
      env.ts          env loader
      index.ts        server entry point
      migrate.ts      SQL migration runner
    migrations/       versioned SQL migrations (0001_init.sql, ...)
  worker/             @oswos/worker — BullMQ worker + Redis
    src/
      env.ts          Redis environment configuration
      index.ts        worker entry point
      smoke.ts        queue connection smoke test
packages/
  shared/             @oswos/shared — shared TypeScript types
tsconfig.base.json    shared TypeScript compiler options
.oxlintrc.json        shared oxlint config
.prettierrc           shared Prettier config
```

## Routes

| Path                          | Page                        |
| ----------------------------- | --------------------------- |
| `/`                           | Hero + GitHub username scan |
| `/result/:platform/:username` | Score card                  |
| `/wall`                       | Leaderboard                 |
| `/tiers`                      | Tier explanations           |

## Worker and Redis

Start Redis from the repository root:

```bash
docker compose up -d redis
```

Set this in your local `.env`:

```env
REDIS_URL=redis://127.0.0.1:6380
```

Redis uses host port 6380 to avoid conflicts with other local projects.
Queue data persists in the `oswos_redis_data` Docker volume.

In a separate terminal, start the worker:

```bash
npm run dev:worker
```

To verify the queue connection while the worker is running:

```bash
npm run smoke:worker
```

The worker should print `Worker completed a job`.

Signed-in users can submit a scan with `POST /api/scans` and check it with
`GET /api/scans/:id`. A successful submission returns `202` and a status URL
in the `Location` header. The API allows one active scan per user and defaults
to three requests per rolling 24 hours (`SCAN_DAILY_LIMIT`). Requests that
create a scan record count toward the limit, including queue failures.

The worker takes a queued scan from `pending` to `running`, then to `done` or
`failed`. It fetches up to 30 of the user's latest PRs in repositories they
do not own and upserts them by user and GitHub PR ID.

Before restarting the API and worker after upgrading, run `npm run db:migrate`
with the existing `BETTER_AUTH_SECRET`. The migration encrypts previously
stored GitHub access and refresh tokens. The API and worker use the same
database, Better Auth secret, and GitHub OAuth credentials from `.env`.

To stop Redis while preserving its data:

```bash
docker compose stop redis
```
