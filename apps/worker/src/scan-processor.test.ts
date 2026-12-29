import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { it } from 'node:test'
import { SCORING_VERSION } from '@oswos/shared'
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import pg from 'pg'
import { fetchRecentPullRequests } from './github.js'
import { createGitHubTokenLoader } from './github-token.js'
import type { JevClient } from './jev-client.js'
import { QUESTION_SET } from './judge.js'
import { createScanJudge, tokensUsedToday } from './judge-store.js'
import {
  createScanProcessor,
  markScanJobFailed,
  rejudgeLatestScans,
  rescoreLatestScans,
} from './scan-processor.js'

const databaseUrl = process.env.DATABASE_URL
const token = 'mock-worker-oauth-token'
const secret = 'test-secret-for-worker-oauth-token'
const actor = 'worker-test-user'
const emptyPage = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }
const pr = {
  githubId: 'PR_test',
  repository: { nameWithOwner: 'upstream/project', owner: { id: 'upstream' } },
  number: 8,
  title: 'Fix docs',
  url: 'https://github.com/upstream/project/pull/8',
  state: 'OPEN',
  description: 'Describe the setup.',
  additions: 2,
  deletions: 1,
  changedFiles: 1,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  closedAt: null,
  mergedAt: null,
  reviews: emptyPage,
  comments: emptyPage,
}

function githubResponse(nodes: unknown[]) {
  return Response.json({
    data: {
      viewer: { id: 'viewer', pullRequests: { ...emptyPage, nodes } },
    },
  })
}

it(
  'processes scans with Postgres and mocked GitHub',
  { skip: databaseUrl ? false : 'DATABASE_URL is required for database integration tests' },
  async (t) => {
    const schema = `worker_test_${randomUUID().replaceAll('-', '')}`
    const admin = new pg.Pool({ connectionString: databaseUrl })
    const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` })
    t.after(async () => {
      await pool.end()
      try {
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      } finally {
        await admin.end()
      }
    })
    await admin.query(`CREATE SCHEMA ${schema}`)
    for (const file of [
      '0002_better_auth.sql',
      '0003_scans.sql',
      '0004_pull_requests.sql',
      '0005_scan_processing.sql',
      '0006_scan_scores.sql',
      '0007_profiles.sql',
      '0008_scoring_v2.sql',
      '0009_jev_judgments.sql',
    ]) {
      const sql = await readFile(new URL(`../../api/migrations/${file}`, import.meta.url), 'utf8')
      await pool.query(sql)
    }
    await pool.query(
      `INSERT INTO "user" (id, name, email, "githubId") VALUES
       ($1, 'Owner', 'worker-owner@example.test', 1234), ('another-user', 'Other', 'other@example.test', 5678)`,
      [actor],
    )
    await pool.query(
      'INSERT INTO profiles (id, github_username) SELECT id, COALESCE("githubUsername", id) FROM "user" ON CONFLICT DO NOTHING',
    )
    const encryptedToken = await symmetricEncrypt({ key: secret, data: token })
    await pool.query(
      `INSERT INTO "account" (id, "userId", "providerId", "accountId", "accessToken")
       VALUES ('github-owner', $1, 'github', '1234', $2),
              ('github-other', 'another-user', 'github', '5678', 'legacy-plaintext-token')`,
      [actor, encryptedToken],
    )

    const getToken = createGitHubTokenLoader(pool, {
      betterAuthUrl: 'http://localhost:3000',
      betterAuthSecret: secret,
      githubClientId: 'mock-client-id',
      githubClientSecret: 'mock-client-secret',
    })

    async function reserve(userId = actor, confirmed = true) {
      const {
        rows: [row],
      } = await pool.query<{ id: string }>(
        `INSERT INTO scans (user_id, dispatch_expires_at)
         VALUES ($1, CASE WHEN $2::boolean THEN NULL ELSE now() + interval '1 minute' END)
         RETURNING id`,
        [userId, confirmed],
      )
      return { scanId: row.id, userId }
    }

    async function scanStatus({ scanId }: { scanId: string }) {
      const {
        rows: [row],
      } = await pool.query<{ status: string }>('SELECT status FROM scans WHERE id = $1', [scanId])
      return row.status
    }

    await t.test('loads the owner token, stores PRs, and safely handles replay and rescan', async () => {
      let job = await reserve()
      let calls = 0
      const processor = createScanProcessor(pool, getToken, (accessToken, options) =>
        fetchRecentPullRequests(accessToken, {
          ...options,
          request: async (_, init) => {
            assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${token}`)
            assert.equal(await scanStatus(job), 'running')
            calls += 1
            return githubResponse([{ ...pr, title: calls === 1 ? 'First title' : 'Updated title' }])
          },
        }),
      )

      assert.equal(await processor({ ...job, userId: 'another-user' }), 'ignored')
      assert.equal(await processor(job), 'done')
      assert.equal(await scanStatus(job), 'done')
      assert.equal(await processor(job), 'ignored')
      assert.equal(calls, 1)

      job = await reserve()
      assert.equal(await processor(job), 'done')
      const { rows } = await pool.query(
        'SELECT user_id, github_id, title, reviews, comments FROM pull_requests',
      )
      assert.deepEqual(rows, [
        { user_id: actor, github_id: pr.githubId, title: 'Updated title', reviews: [], comments: [] },
      ])
      const { rows: scores } = await pool.query<{
        scan_id: string
        score: number
        pr_count: number
        scoring_version: number
        ranked: boolean
      }>('SELECT scan_id, score, pr_count, scoring_version, ranked FROM scan_scores WHERE scan_id = $1', [
        job.scanId,
      ])
      assert.equal(scores.length, 1)
      assert.equal(scores[0].pr_count, 1)
      assert.ok(scores[0].score >= 0 && scores[0].score <= 100)
      assert.equal(scores[0].scoring_version, SCORING_VERSION)
      // One open PR is not enough evidence to rank the profile.
      assert.equal(scores[0].ranked, false)
      assert.equal(calls, 2)
    })

    await t.test('stores scoring signals and re-scores only the latest outdated score', async () => {
      const job = await reserve()
      const processor = createScanProcessor(pool, getToken, (accessToken, options) =>
        fetchRecentPullRequests(accessToken, {
          ...options,
          request: async () =>
            githubResponse([
              {
                ...pr,
                // Later steps expect the title from the first step.
                title: 'Updated title',
                author: { login: 'worker-test-user' },
                isDraft: false,
                mergedBy: null,
                authorAssociation: 'CONTRIBUTOR',
                repository: { ...pr.repository, stargazerCount: 42 },
                closingIssuesReferences: { totalCount: 1 },
                files: { nodes: [{ path: 'docs/setup.md', additions: 2, deletions: 1 }] },
              },
            ]),
        }),
      )
      assert.equal(await processor(job), 'done')
      const {
        rows: [stored],
      } = await pool.query(
        `SELECT is_draft, author_login, merged_by_login, author_association, repository_stars,
           closing_issue_count, files
         FROM pull_requests WHERE user_id = $1 AND github_id = $2`,
        [actor, pr.githubId],
      )
      assert.deepEqual(stored, {
        is_draft: false,
        author_login: 'worker-test-user',
        merged_by_login: null,
        author_association: 'CONTRIBUTOR',
        repository_stars: 42,
        closing_issue_count: 1,
        files: [{ path: 'docs/setup.md', additions: 2, deletions: 1 }],
      })

      const { rows: before } = await pool.query<{
        scan_id: string
        score: number
        roast: string
        metrics: unknown
      }>(
        `SELECT scan_id, score, roast, metrics FROM scan_scores
         WHERE user_id = $1 ORDER BY created_at DESC, scan_id DESC`,
        [actor],
      )
      assert.equal(before[0].scan_id, job.scanId)
      await pool.query(
        `UPDATE scan_scores SET scoring_version = 1, score = 99, roast = 'Old verdict', ranked = true
         WHERE user_id = $1`,
        [actor],
      )

      assert.deepEqual(await rescoreLatestScans(pool), { outdated: 1, updated: 1 })
      const { rows: after } = await pool.query<{
        scan_id: string
        score: number
        roast: string
        scoring_version: number
        ranked: boolean
        metrics: unknown
      }>(
        `SELECT scan_id, score, roast, scoring_version, ranked, metrics FROM scan_scores
         WHERE user_id = $1 ORDER BY created_at DESC, scan_id DESC`,
        [actor],
      )
      // The latest score comes back exactly as the scan computed it. Older scores stay untouched.
      assert.deepEqual(after[0], {
        scan_id: job.scanId,
        score: before[0].score,
        roast: before[0].roast,
        scoring_version: SCORING_VERSION,
        ranked: false,
        metrics: before[0].metrics,
      })
      for (const older of after.slice(1)) {
        assert.equal(older.scoring_version, 1)
        assert.equal(older.score, 99)
      }
      assert.deepEqual(await rescoreLatestScans(pool), { outdated: 0, updated: 0 })

      // A stored PR in a small repo the user runs is left out when re-scoring.
      await pool.query(
        `INSERT INTO pull_requests (
           user_id, github_id, repository, number, title, url, state, additions, deletions, changed_files,
           created_at, updated_at, author_login, merged_by_login, author_association, repository_stars
         ) VALUES ($1, 'PR_own', 'friend/team-app', 1, 'Team feature', 'https://github.com/friend/team-app/pull/1',
           'MERGED', 300, 20, 4, now(), now(), 'worker-test-user', 'worker-test-user', 'COLLABORATOR', 2)`,
        [actor],
      )
      try {
        await pool.query('UPDATE scan_scores SET scoring_version = 1 WHERE scan_id = $1', [job.scanId])
        assert.deepEqual(await rescoreLatestScans(pool), { outdated: 1, updated: 1 })
        const {
          rows: [rescored],
        } = await pool.query<{ score: number; pr_count: number }>(
          'SELECT score, pr_count FROM scan_scores WHERE scan_id = $1',
          [job.scanId],
        )
        assert.deepEqual(rescored, { score: before[0].score, pr_count: 1 })
      } finally {
        await pool.query(`DELETE FROM pull_requests WHERE github_id = 'PR_own'`)
      }
    })

    await t.test('waits for dispatch confirmation and records a GitHub failure', async () => {
      const job = await reserve(actor, false)
      let fetches = 0
      const processor = createScanProcessor(pool, getToken, (accessToken, options) =>
        fetchRecentPullRequests(accessToken, {
          ...options,
          request: async () => {
            fetches += 1
            return new Response(null, { status: 401 })
          },
        }),
      )
      assert.equal(await processor(job), 'awaiting-dispatch')
      assert.equal(fetches, 0)
      await pool.query('UPDATE scans SET dispatch_expires_at = NULL WHERE id = $1', [job.scanId])
      await assert.rejects(processor(job), /GitHub PR ingestion failed/)
      assert.equal(await scanStatus(job), 'failed')
      assert.equal(fetches, 1)
    })

    await t.test('does not read a legacy plaintext token', async () => {
      const job = await reserve('another-user')
      const processor = createScanProcessor(pool, getToken, async () =>
        assert.fail('Unencrypted credentials must not reach GitHub'),
      )
      await assert.rejects(processor(job), /GitHub PR ingestion failed/)
      assert.equal(await scanStatus(job), 'failed')
    })

    await t.test('rolls back PR storage if one of the rows cannot be saved', async () => {
      const job = await reserve()
      const processor = createScanProcessor(pool, getToken, (accessToken, options) =>
        fetchRecentPullRequests(accessToken, {
          ...options,
          request: async () =>
            githubResponse([
              { ...pr, title: 'Should not save' },
              { ...pr, githubId: 'bad', number: 0 },
            ]),
        }),
      )
      await assert.rejects(processor(job), /GitHub PR ingestion failed/)
      assert.equal(await scanStatus(job), 'failed')
      const { rows } = await pool.query('SELECT title FROM pull_requests')
      assert.deepEqual(rows, [{ title: 'Updated title' }])
      const { rows: scores } = await pool.query('SELECT scan_id FROM scan_scores WHERE scan_id = $1', [
        job.scanId,
      ])
      assert.equal(scores.length, 0)
    })

    await t.test('a superseded worker cannot overwrite a later delivery', async () => {
      let releaseFirst!: () => void
      let signalStarted!: () => void
      const blocked = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      const started = new Promise<void>((resolve) => {
        signalStarted = resolve
      })
      const job = await reserve()
      const processor = createScanProcessor(pool, getToken, (accessToken, options) =>
        fetchRecentPullRequests(accessToken, {
          ...options,
          request: async () => {
            signalStarted()
            await blocked
            return githubResponse([{ ...pr, title: 'Stale title' }])
          },
        }),
      )
      const first = processor(job)
      await Promise.race([started, first.then(() => assert.fail('First delivery did not start'))])
      try {
        const replacement = createScanProcessor(pool, getToken, (accessToken, options) =>
          fetchRecentPullRequests(accessToken, {
            ...options,
            request: async () => githubResponse([{ ...pr, title: 'Replacement title' }]),
          }),
        )
        assert.equal(await replacement(job), 'done')
      } finally {
        releaseFirst()
      }
      assert.equal(await first, 'ignored')
      await markScanJobFailed(pool, job)
      assert.equal(await scanStatus(job), 'done')
      const { rows } = await pool.query('SELECT title FROM pull_requests')
      assert.deepEqual(rows, [{ title: 'Replacement title' }])
    })

    await t.test('refreshes an expired access token and stores the replacement encrypted', async (t) => {
      const refreshToken = await symmetricEncrypt({ key: secret, data: 'mock-refresh-token' })
      await pool.query(
        `UPDATE "account" SET "refreshToken" = $1, "accessTokenExpiresAt" = now() - interval '1 minute'
         WHERE id = 'github-owner'`,
        [refreshToken],
      )
      t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0]) => {
        const url = input instanceof Request ? input.url : String(input)
        assert.equal(url, 'https://github.com/login/oauth/access_token')
        return Response.json({
          access_token: 'new-mock-access-token',
          refresh_token: 'new-mock-refresh-token',
          token_type: 'bearer',
          expires_in: 3600,
        })
      })
      assert.equal(await getToken(actor), 'new-mock-access-token')
      const {
        rows: [stored],
      } = await pool.query<{ accessToken: string; refreshToken: string }>(
        `SELECT "accessToken", "refreshToken" FROM "account" WHERE id = 'github-owner'`,
      )
      assert.notEqual(stored.accessToken, 'new-mock-access-token')
      assert.notEqual(stored.refreshToken, 'new-mock-refresh-token')
      assert.equal(await symmetricDecrypt({ key: secret, data: stored.accessToken }), 'new-mock-access-token')
      assert.equal(
        await symmetricDecrypt({ key: secret, data: stored.refreshToken }),
        'new-mock-refresh-token',
      )
    })

    await t.test(
      'asks Jev before storing, reuses unchanged answers, and re-scores when the mode changes',
      async () => {
        const settings = {
          mode: 'on' as const,
          apiKey: 'test-key',
          model: 'jev-1.16.0',
          baseUrl: 'https://api.typesafe.ai',
          dailyTokenBudget: 1_000_000,
        }
        let asks = 0
        const client: JevClient = {
          async ask() {
            asks += 1
            return {
              model: 'jev-1.16.0',
              inputTokens: 1200,
              answers: {
                template_only: { type: 'noul', noul: 0.95 },
                practice_repo: { type: 'noul', noul: 0.02 },
              },
            }
          },
        }
        const scanWith = (judgeClient: JevClient) =>
          createScanProcessor(
            pool,
            async () => token,
            (accessToken, options) =>
              fetchRecentPullRequests(accessToken, {
                ...options,
                request: async () => githubResponse([{ ...pr, title: 'Updated title' }]),
              }),
            createScanJudge(pool, settings, judgeClient),
          )
        const latestScore = async (scanId: string) => {
          const {
            rows: [row],
          } = await pool.query<{
            judge_version: string | null
            score: number
            metrics: { judge?: { judgedPrs: number } }
          }>('SELECT judge_version, score, metrics FROM scan_scores WHERE scan_id = $1', [scanId])
          return row
        }

        try {
          let job = await reserve()
          assert.equal(await scanWith(client)(job), 'done')
          assert.equal(asks, 1)
          const {
            rows: [judged],
          } = await pool.query(
            `SELECT question_set, model, input_tokens, answers FROM pr_judgments
           WHERE user_id = $1 AND github_id = $2`,
            [actor, pr.githubId],
          )
          assert.deepEqual(judged, {
            question_set: QUESTION_SET,
            model: 'jev-1.16.0',
            input_tokens: 1200,
            answers: { templateOnly: 0.95, practiceRepo: 0.02 },
          })
          let score = await latestScore(job.scanId)
          assert.equal(score.judge_version, 'on:jev-1.16.0/q1')
          assert.equal(score.metrics.judge?.judgedPrs, 1)
          assert.equal(await tokensUsedToday(pool), 1200)

          // The same PR is not asked about again.
          job = await reserve()
          assert.equal(await scanWith(client)(job), 'done')
          assert.equal(asks, 1)

          // Turning judging off re-scores from storage without asking Jev; turning it back on uses stored answers.
          assert.deepEqual(await rescoreLatestScans(pool, { mode: 'off', model: '' }), {
            outdated: 1,
            updated: 1,
          })
          score = await latestScore(job.scanId)
          assert.equal(score.judge_version, null)
          assert.equal(score.metrics.judge, undefined)
          assert.deepEqual(await rescoreLatestScans(pool, settings), { outdated: 1, updated: 1 })
          assert.equal((await latestScore(job.scanId)).metrics.judge?.judgedPrs, 1)
          assert.equal(asks, 1)

          // Re-judging asks only about PRs without current answers.
          await pool.query('DELETE FROM pr_judgments')
          const rejudged = await rejudgeLatestScans(pool, settings, client)
          assert.deepEqual(rejudged, { profiles: 1, judged: 1, failed: 0, skipped: 0, updated: 1 })
          assert.equal(asks, 2)

          // When Jev fails, the scan still finishes, scored by the rules.
          await pool.query('DELETE FROM pr_judgments')
          job = await reserve()
          const down: JevClient = {
            async ask() {
              throw new Error('Jev is down')
            },
          }
          assert.equal(await scanWith(down)(job), 'done')
          score = await latestScore(job.scanId)
          assert.equal(score.metrics.judge?.judgedPrs, 0)
          assert.equal(score.judge_version, 'on:jev-1.16.0/q1')
        } finally {
          await pool.query('DELETE FROM pr_judgments')
        }
      },
    )
  },
)
