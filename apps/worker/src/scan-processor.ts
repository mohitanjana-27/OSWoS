import { randomUUID } from 'node:crypto'
import { SCORING_VERSION, type JudgeMode, type ScanJobData } from '@oswos/shared'
import type pg from 'pg'
import { selectContributions } from './contributions.js'
import { fetchRecentPullRequests, MAX_PULL_REQUESTS, type GitHubPullRequestDetails } from './github.js'
import type { JevClient } from './jev-client.js'
import type { JevSettings } from './jev-config.js'
import {
  judgePullRequests,
  judgeVersion,
  usableJudgments,
  type JudgeableComment,
  type JudgeableReview,
  type JudgeRun,
  type StoredJudgment,
} from './judge.js'
import {
  loadJudgments,
  saveJudgments,
  scoreJudgeVersion,
  tokensUsedToday,
  type ScanJudge,
} from './judge-store.js'
import { scorePullRequests, type ComputedScore, type ScorablePullRequest, type ScoreJudge } from './scorer.js'

const scanIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function isScanJobData(value: unknown): value is ScanJobData {
  if (!value || typeof value !== 'object') return false
  const { scanId, userId } = value as Partial<ScanJobData>
  return (
    typeof scanId === 'string' &&
    scanId.length === 36 &&
    scanIdPattern.test(scanId) &&
    typeof userId === 'string' &&
    userId.length > 0
  )
}

export async function markScanJobFailed(pool: pg.Pool, { scanId, userId }: ScanJobData) {
  await pool.query(
    `UPDATE scans SET status = 'failed', finished_at = statement_timestamp(),
       processing_attempt_id = NULL, dispatch_expires_at = NULL
     WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'running')`,
    [scanId, userId],
  )
}

/** The scorer's view of Jev's answers, or null for a rules-only score. */
function scoreJudge(
  mode: JudgeMode,
  model: string,
  judgments: ReadonlyMap<string, StoredJudgment>,
): ScoreJudge | null {
  return mode === 'off' ? null : { mode, version: judgeVersion(model), judgments: usableJudgments(judgments) }
}

async function savePullRequests(
  pool: pg.Pool,
  { scanId, userId }: ScanJobData,
  attemptId: string,
  pullRequests: GitHubPullRequestDetails[],
  judged: { judge: ScanJudge; run: JudgeRun } | null,
): Promise<boolean> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Fence a stale worker from updating a scan already reclaimed after a stall.
    const completion = await client.query(
      `UPDATE scans SET status = 'done', finished_at = statement_timestamp(), processing_attempt_id = NULL
       WHERE id = $1 AND user_id = $2 AND status = 'running' AND processing_attempt_id = $3`,
      [scanId, userId, attemptId],
    )
    if (completion.rowCount) {
      if (pullRequests.length > 0) {
        await client.query(
          `INSERT INTO pull_requests (
             user_id, github_id, repository, number, title, url, state, description, additions,
             deletions, changed_files, created_at, updated_at, closed_at, merged_at, reviews, comments,
             is_draft, author_login, merged_by_login, author_association, repository_stars,
             repository_description, closing_issue_count, files
           )
           SELECT $1, "githubId", repository, number, title, url, state, description, additions,
             deletions, "changedFiles", "createdAt", "updatedAt", "closedAt", "mergedAt", reviews, comments,
             "isDraft", "authorLogin", "mergedByLogin", "authorAssociation", "repositoryStars",
             "repositoryDescription", "closingIssueCount", files
           FROM jsonb_to_recordset($2::jsonb) AS pr(
             "githubId" text, repository text, number integer, title text, url text, state text,
             description text, additions integer, deletions integer, "changedFiles" integer,
             "createdAt" timestamptz, "updatedAt" timestamptz, "closedAt" timestamptz,
             "mergedAt" timestamptz, reviews jsonb, comments jsonb, "isDraft" boolean,
             "authorLogin" text, "mergedByLogin" text, "authorAssociation" text,
             "repositoryStars" integer, "repositoryDescription" text, "closingIssueCount" integer, files jsonb
           )
           ON CONFLICT (user_id, github_id) DO UPDATE SET
             repository = EXCLUDED.repository, number = EXCLUDED.number, title = EXCLUDED.title,
             url = EXCLUDED.url, state = EXCLUDED.state, description = EXCLUDED.description,
             additions = EXCLUDED.additions, deletions = EXCLUDED.deletions,
             changed_files = EXCLUDED.changed_files, created_at = EXCLUDED.created_at,
             updated_at = EXCLUDED.updated_at, closed_at = EXCLUDED.closed_at,
             merged_at = EXCLUDED.merged_at, reviews = EXCLUDED.reviews, comments = EXCLUDED.comments,
             is_draft = EXCLUDED.is_draft, author_login = EXCLUDED.author_login,
             merged_by_login = EXCLUDED.merged_by_login, author_association = EXCLUDED.author_association,
             repository_stars = EXCLUDED.repository_stars,
             repository_description = EXCLUDED.repository_description,
             closing_issue_count = EXCLUDED.closing_issue_count, files = EXCLUDED.files`,
          [userId, JSON.stringify(pullRequests)],
        )
      }
      if (judged) await saveJudgments(client, userId, judged.run.fresh)

      const { rows: users } = await client.query<{ githubUsername: string | null }>(
        `SELECT github_username AS "githubUsername" FROM profiles WHERE id = $1`,
        [userId],
      )
      const computed = scorePullRequests(pullRequests, {
        username: users[0]?.githubUsername,
        judge: judged ? scoreJudge(judged.judge.mode, judged.judge.model, judged.run.judgments) : null,
      })
      await client.query(
        `INSERT INTO scan_scores (
           scan_id, user_id, score, tier_id, roast, pr_count, metrics, scoring_version, ranked, judge_version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
         ON CONFLICT (scan_id) DO UPDATE SET
           score = EXCLUDED.score, tier_id = EXCLUDED.tier_id, roast = EXCLUDED.roast,
           pr_count = EXCLUDED.pr_count, metrics = EXCLUDED.metrics,
           scoring_version = EXCLUDED.scoring_version, ranked = EXCLUDED.ranked,
           judge_version = EXCLUDED.judge_version, created_at = statement_timestamp()`,
        [
          scanId,
          userId,
          computed.score,
          computed.tier.id,
          computed.roast,
          computed.metrics.prCount,
          JSON.stringify(computed.metrics),
          SCORING_VERSION,
          computed.ranked,
          judged?.judge.scoreVersion ?? null,
        ],
      )
    }
    await client.query('COMMIT')
    return completion.rowCount === 1
  } catch {
    await client.query('ROLLBACK').catch(() => {})
    throw new Error('Could not store GitHub pull requests')
  } finally {
    client.release()
  }
}

export function createScanProcessor(
  pool: pg.Pool,
  getToken: (userId: string) => Promise<string>,
  fetchPullRequests: typeof fetchRecentPullRequests = fetchRecentPullRequests,
  /** Asks Jev about each PR. Null scores by the rules alone. */
  judge: ScanJudge | null = null,
) {
  return async (
    job: ScanJobData,
    signal?: AbortSignal,
  ): Promise<'done' | 'ignored' | 'awaiting-dispatch'> => {
    const { scanId, userId } = job
    const attemptId = randomUUID()
    const params = [scanId, userId, attemptId]
    const claim = await pool.query(
      `UPDATE scans SET status = 'running', started_at = COALESCE(started_at, statement_timestamp()),
         processing_attempt_id = $3
       WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'running') AND dispatch_expires_at IS NULL`,
      params,
    )
    if (!claim.rowCount) {
      const waiting = await pool.query(
        `SELECT 1 FROM scans WHERE id = $1 AND user_id = $2 AND status = 'pending'
         AND (dispatch_expires_at IS NULL OR dispatch_expires_at > statement_timestamp())`,
        [scanId, userId],
      )
      return waiting.rowCount ? 'awaiting-dispatch' : 'ignored'
    }

    try {
      signal?.throwIfAborted()
      const { rows: profiles } = await pool.query<{ github_username: string | null }>(
        'SELECT github_username FROM profiles WHERE id = $1',
        [userId],
      )
      const login = profiles[0]?.github_username
      if (!login) throw new Error('Profile has no GitHub username')
      const token = await getToken(userId)
      const prs = await fetchPullRequests(token, { signal, login })
      signal?.throwIfAborted()

      // Ask Jev before the transaction opens, so no network call holds it. A failure leaves the rules in charge.
      let judged: { judge: ScanJudge; run: JudgeRun } | null = null
      if (judge) {
        const run = await judge
          .judge(prs, { userId, username: login, signal })
          .catch((): JudgeRun => ({ judgments: new Map(), fresh: [], failed: prs.length, skipped: 0 }))
        signal?.throwIfAborted()
        judged = { judge, run }
      }
      return (await savePullRequests(pool, job, attemptId, prs, judged)) ? 'done' : 'ignored'
    } catch {
      // A lost BullMQ lock causes a redelivery. Leave the scan claimable.
      if (signal?.aborted) return 'ignored'

      await pool.query(
        `UPDATE scans SET status = 'failed', finished_at = statement_timestamp(), processing_attempt_id = NULL
         WHERE id = $1 AND user_id = $2 AND status = 'running' AND processing_attempt_id = $3`,
        params,
      )
      throw new Error('GitHub PR ingestion failed')
    }
  }
}

interface StoredPullRequest extends Omit<ScorablePullRequest, 'createdAt' | 'reviews'> {
  createdAt: Date
  repositoryDescription: string | null
  reviews: JudgeableReview[]
  comments: JudgeableComment[]
}

interface LatestScore {
  scanId: string
  userId: string
  username: string | null
  scoredAt: Date
}

/** Each profile's latest score. With versions given, only scores computed under other versions. */
async function latestScores(
  pool: pg.Pool,
  outdatedFor?: { scoringVersion: number; judgeVersion: string | null },
): Promise<LatestScore[]> {
  const { rows } = await pool.query<LatestScore>(
    `SELECT scan_id AS "scanId", user_id AS "userId", github_username AS username, scored_at AS "scoredAt"
     FROM (
       SELECT DISTINCT ON (s.user_id) s.scan_id, s.user_id, s.scoring_version, s.judge_version,
         p.github_username, COALESCE(sc.finished_at, s.created_at) AS scored_at
       FROM scan_scores s
       JOIN profiles p ON p.id = s.user_id
       JOIN scans sc ON sc.id = s.scan_id
       ORDER BY s.user_id, s.created_at DESC, s.scan_id DESC
     ) AS latest
     WHERE NOT $1::boolean OR scoring_version < $2 OR judge_version IS DISTINCT FROM $3`,
    [outdatedFor !== undefined, outdatedFor?.scoringVersion ?? 0, outdatedFor?.judgeVersion ?? null],
  )
  return rows
}

/** The PRs the latest scan scored, rebuilt from storage: the 30 newest outside the user's own repos. */
async function storedContributions(pool: pg.Pool, { userId, username }: LatestScore) {
  const { rows } = await pool.query<StoredPullRequest>(
    `SELECT github_id AS "githubId", repository, repository_description AS "repositoryDescription", url, title,
       state, description, additions, deletions, changed_files AS "changedFiles", created_at AS "createdAt",
       reviews, comments, is_draft AS "isDraft", author_login AS "authorLogin", merged_by_login AS "mergedByLogin",
       author_association AS "authorAssociation", repository_stars AS "repositoryStars",
       closing_issue_count AS "closingIssueCount", files
     FROM pull_requests
     WHERE user_id = $1
     ORDER BY created_at DESC, github_id`,
    [userId],
  )
  return selectContributions(rows, MAX_PULL_REQUESTS, username).map((pr) => ({
    ...pr,
    createdAt: pr.createdAt.toISOString(),
  }))
}

async function updateScore(
  pool: pg.Pool,
  scanId: string,
  computed: ComputedScore,
  judgeVersionValue: string | null,
): Promise<number> {
  const result = await pool.query(
    `UPDATE scan_scores SET score = $2, tier_id = $3, roast = $4, pr_count = $5, metrics = $6::jsonb,
       scoring_version = $7, ranked = $8, judge_version = $9
     WHERE scan_id = $1`,
    [
      scanId,
      computed.score,
      computed.tier.id,
      computed.roast,
      computed.metrics.prCount,
      JSON.stringify(computed.metrics),
      SCORING_VERSION,
      computed.ranked,
      judgeVersionValue,
    ],
  )
  return result.rowCount ?? 0
}

/**
 * Recomputes each profile's latest score if an older scoring version or another judge setting produced it,
 * from the PRs and Jev answers already stored. Never calls GitHub or Jev. Older scans stay as they are: their
 * PRs may have changed since.
 */
export async function rescoreLatestScans(
  pool: pg.Pool,
  settings: Pick<JevSettings, 'mode' | 'model'> = { mode: 'off', model: '' },
): Promise<{ outdated: number; updated: number }> {
  const judgeVersionValue = scoreJudgeVersion(settings)
  const latest = await latestScores(pool, {
    scoringVersion: SCORING_VERSION,
    judgeVersion: judgeVersionValue,
  })

  let updated = 0
  for (const score of latest) {
    const contributions = await storedContributions(pool, score)
    const judgments =
      settings.mode === 'off'
        ? new Map<string, StoredJudgment>()
        : await loadJudgments(
            pool,
            score.userId,
            contributions.map(({ githubId }) => githubId),
          )
    // Judge open PRs as they stood when the scan ran.
    const computed = scorePullRequests(contributions, {
      username: score.username,
      now: score.scoredAt.getTime(),
      judge: scoreJudge(settings.mode, settings.model, judgments),
    })
    updated += await updateScore(pool, score.scanId, computed, judgeVersionValue)
  }
  return { outdated: latest.length, updated }
}

/**
 * Asks Jev about each latest score's PRs that lack current answers, within the daily budget, then recomputes
 * those scores. Use it after changing the questions or the model, or to fill in PRs a scan could not judge.
 */
export async function rejudgeLatestScans(
  pool: pg.Pool,
  settings: Pick<JevSettings, 'mode' | 'model' | 'dailyTokenBudget'>,
  client: JevClient,
): Promise<{ profiles: number; judged: number; failed: number; skipped: number; updated: number }> {
  if (settings.mode === 'off') throw new Error('Set JEV_MODE to shadow or on before re-judging')
  const judgeVersionValue = scoreJudgeVersion(settings)
  let tokenBudget = settings.dailyTokenBudget - (await tokensUsedToday(pool))
  const totals = { profiles: 0, judged: 0, failed: 0, skipped: 0, updated: 0 }

  for (const score of await latestScores(pool)) {
    totals.profiles += 1
    const contributions = await storedContributions(pool, score)
    const cached = await loadJudgments(
      pool,
      score.userId,
      contributions.map(({ githubId }) => githubId),
    )
    const run = await judgePullRequests(contributions, {
      client,
      model: settings.model,
      username: score.username,
      cached,
      tokenBudget,
    })
    await saveJudgments(pool, score.userId, run.fresh)
    tokenBudget -= run.fresh.reduce((sum, { inputTokens }) => sum + inputTokens, 0)
    totals.judged += run.fresh.length
    totals.failed += run.failed
    totals.skipped += run.skipped

    const computed = scorePullRequests(contributions, {
      username: score.username,
      now: score.scoredAt.getTime(),
      judge: scoreJudge(settings.mode, settings.model, run.judgments),
    })
    totals.updated += await updateScore(pool, score.scanId, computed, judgeVersionValue)
  }
  return totals
}
