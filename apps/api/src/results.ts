import { tierById, tierForScore, type ScoreMetrics, type StoredScoreResult } from '@oswos/shared'
import type pg from 'pg'

export interface ResultService {
  findLatestByUserId(userId: string): Promise<StoredScoreResult | null>
  findLatestByGitHubUsername(username: string): Promise<StoredScoreResult | null>
}

interface ScoreRow {
  scan_id: string
  github_username: string
  score: number
  tier_id: string
  roast: string
  ranked: boolean
  metrics: ScoreMetrics
  created_at: Date
}

/** Shadow-mode answers are unchecked and do not set the score, so they stay out of public results. */
function publicMetrics(metrics: ScoreMetrics): ScoreMetrics {
  if (metrics.judge?.mode !== 'shadow') return metrics
  const copy = { ...metrics }
  delete copy.judge
  return copy
}

function toStoredScoreResult(row: ScoreRow): StoredScoreResult {
  return {
    scanId: row.scan_id,
    profile: {
      platform: 'github',
      username: row.github_username,
    },
    score: row.score,
    // The stored tier matches the stored roast, even if tier ranges change later.
    tier: tierById(row.tier_id) ?? tierForScore(row.score),
    roast: row.roast,
    scoredAt: row.created_at.toISOString(),
    ranked: row.ranked,
    metrics: publicMetrics(row.metrics),
  }
}

export function createResultService(pool: pg.Pool): ResultService {
  return {
    async findLatestByUserId(userId) {
      const { rows } = await pool.query<ScoreRow>(
        `SELECT s.scan_id, p.github_username, s.score, s.tier_id, s.roast, s.ranked, s.metrics, s.created_at
         FROM scan_scores s
         JOIN profiles p ON p.id = s.user_id
         WHERE s.user_id = $1 AND p.github_username IS NOT NULL
         ORDER BY s.created_at DESC
         LIMIT 1`,
        [userId],
      )
      return rows[0] ? toStoredScoreResult(rows[0]) : null
    },

    async findLatestByGitHubUsername(username) {
      const { rows } = await pool.query<ScoreRow>(
        `SELECT s.scan_id, p.github_username, s.score, s.tier_id, s.roast, s.ranked, s.metrics, s.created_at
         FROM scan_scores s
         JOIN profiles p ON p.id = s.user_id
         WHERE LOWER(p.github_username) = LOWER($1)
         ORDER BY s.created_at DESC
         LIMIT 1`,
        [username],
      )
      return rows[0] ? toStoredScoreResult(rows[0]) : null
    },
  }
}
