import { randomUUID } from 'node:crypto'
import { SCORING_VERSION, type ScanJobData } from '@oswos/shared'
import type pg from 'pg'
import { selectContributions } from './contributions.js'
import { fetchRecentPullRequests, MAX_PULL_REQUESTS, type GitHubPullRequestDetails } from './github.js'
import { scorePullRequests, type ScorablePullRequest } from './scorer.js'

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

async function savePullRequests(
  pool: pg.Pool,
  { scanId, userId }: ScanJobData,
  attemptId: string,
  pullRequests: GitHubPullRequestDetails[],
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
             closing_issue_count, files
           )
           SELECT $1, "githubId", repository, number, title, url, state, description, additions,
             deletions, "changedFiles", "createdAt", "updatedAt", "closedAt", "mergedAt", reviews, comments,
             "isDraft", "authorLogin", "mergedByLogin", "authorAssociation", "repositoryStars",
             "closingIssueCount", files
           FROM jsonb_to_recordset($2::jsonb) AS pr(
             "githubId" text, repository text, number integer, title text, url text, state text,
             description text, additions integer, deletions integer, "changedFiles" integer,
             "createdAt" timestamptz, "updatedAt" timestamptz, "closedAt" timestamptz,
             "mergedAt" timestamptz, reviews jsonb, comments jsonb, "isDraft" boolean,
             "authorLogin" text, "mergedByLogin" text, "authorAssociation" text,
             "repositoryStars" integer, "closingIssueCount" integer, files jsonb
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
             closing_issue_count = EXCLUDED.closing_issue_count, files = EXCLUDED.files`,
          [userId, JSON.stringify(pullRequests)],
        )
      }

      const { rows: users } = await client.query<{ githubUsername: string | null }>(
        `SELECT github_username AS "githubUsername" FROM profiles WHERE id = $1`,
        [userId],
      )
      const computed = scorePullRequests(pullRequests, { username: users[0]?.githubUsername })
      await client.query(
        `INSERT INTO scan_scores (
           scan_id, user_id, score, tier_id, roast, pr_count, metrics, scoring_version, ranked
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
         ON CONFLICT (scan_id) DO UPDATE SET
           score = EXCLUDED.score, tier_id = EXCLUDED.tier_id, roast = EXCLUDED.roast,
           pr_count = EXCLUDED.pr_count, metrics = EXCLUDED.metrics,
           scoring_version = EXCLUDED.scoring_version, ranked = EXCLUDED.ranked,
           created_at = statement_timestamp()`,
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
      return (await savePullRequests(pool, job, attemptId, prs)) ? 'done' : 'ignored'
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

type StoredPullRequest = Omit<ScorablePullRequest, 'createdAt'> & { createdAt: Date }

/**
 * Recomputes each profile's latest score that an older scoring version produced, from the PRs already
 * stored for the profile. Older scans stay as they are: their PRs may have changed since.
 */
export async function rescoreLatestScans(pool: pg.Pool): Promise<{ outdated: number; updated: number }> {
  const { rows: latest } = await pool.query<{
    scanId: string
    userId: string
    username: string | null
    scoredAt: Date
  }>(
    `SELECT scan_id AS "scanId", user_id AS "userId", github_username AS username, scored_at AS "scoredAt"
     FROM (
       SELECT DISTINCT ON (s.user_id) s.scan_id, s.user_id, s.scoring_version, p.github_username,
         COALESCE(sc.finished_at, s.created_at) AS scored_at
       FROM scan_scores s
       JOIN profiles p ON p.id = s.user_id
       JOIN scans sc ON sc.id = s.scan_id
       ORDER BY s.user_id, s.created_at DESC, s.scan_id DESC
     ) AS latest
     WHERE scoring_version < $1`,
    [SCORING_VERSION],
  )

  let updated = 0
  for (const { scanId, userId, username, scoredAt } of latest) {
    // Every stored PR, newest first. As in a scan, the user's own repos are dropped before taking the 30 newest.
    const { rows } = await pool.query<StoredPullRequest>(
      `SELECT github_id AS "githubId", repository, title, state, description, additions, deletions,
         changed_files AS "changedFiles", created_at AS "createdAt", reviews, is_draft AS "isDraft",
         author_login AS "authorLogin", merged_by_login AS "mergedByLogin",
         author_association AS "authorAssociation", repository_stars AS "repositoryStars",
         closing_issue_count AS "closingIssueCount", files
       FROM pull_requests
       WHERE user_id = $1
       ORDER BY created_at DESC, github_id`,
      [userId],
    )
    const contributions = selectContributions(rows, MAX_PULL_REQUESTS, username)
    // Judge open PRs as they stood when the scan ran.
    const computed = scorePullRequests(
      contributions.map((pr) => ({ ...pr, createdAt: pr.createdAt.toISOString() })),
      { username, now: scoredAt.getTime() },
    )
    const result = await pool.query(
      `UPDATE scan_scores SET score = $2, tier_id = $3, roast = $4, pr_count = $5, metrics = $6::jsonb,
         scoring_version = $7, ranked = $8
       WHERE scan_id = $1 AND scoring_version < $7`,
      [
        scanId,
        computed.score,
        computed.tier.id,
        computed.roast,
        computed.metrics.prCount,
        JSON.stringify(computed.metrics),
        SCORING_VERSION,
        computed.ranked,
      ],
    )
    updated += result.rowCount ?? 0
  }
  return { outdated: latest.length, updated }
}
