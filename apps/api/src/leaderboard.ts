import { tierById, tierForScore, type LeaderboardResponse, type ScoreResult } from '@oswos/shared'
import type pg from 'pg'

interface LeaderboardRow {
  github_username: string
  score: number
  tier_id: string
  roast: string
  ranked: boolean
  pr_count: number
}

function toScoreResult(row: LeaderboardRow): ScoreResult {
  return {
    profile: { platform: 'github', username: row.github_username },
    score: row.score,

    tier: tierById(row.tier_id) ?? tierForScore(row.score),
    roast: row.roast,
  }
}

export async function getLeaderboard(
  pool: pg.Pool,
  { limit }: { limit: number },
): Promise<LeaderboardResponse> {
  const { rows } = await pool.query<LeaderboardRow>(
    `WITH latest AS (
       SELECT DISTINCT ON (s.user_id)
         s.user_id, p.github_username, s.score, s.tier_id, s.roast, s.ranked, s.pr_count
       FROM scan_scores s
       JOIN profiles p ON p.id = s.user_id
       WHERE p.github_username IS NOT NULL
       ORDER BY s.user_id, s.created_at DESC, s.scan_id DESC
     ), ordered AS (
       SELECT latest.*, row_number() OVER (
         PARTITION BY ranked ORDER BY score ASC, github_username ASC, user_id ASC
       ) AS position
       FROM latest
       WHERE pr_count > 0
     )
     SELECT github_username, score, tier_id, roast, ranked, pr_count
     FROM ordered
     WHERE position <= $1
     ORDER BY ranked DESC, position ASC`,
    [limit],
  )

  const response: LeaderboardResponse = { entries: [], provisional: [] }
  for (const row of rows) {
    const result = toScoreResult(row)
    if (row.ranked) {
      response.entries.push({ ...result, rank: response.entries.length + 1 })
    } else {
      response.provisional.push({ ...result, prCount: row.pr_count })
    }
  }
  return response
}
