import { tierById, tierForScore, type LeaderboardEntry } from '@oswos/shared'
import type pg from 'pg'

interface LeaderboardRow {
  github_username: string
  score: number
  tier_id: string
  roast: string
}

function toLeaderboardEntry(row: LeaderboardRow, index: number): LeaderboardEntry {
  return {
    profile: { platform: 'github', username: row.github_username },
    score: row.score,
    // The stored tier matches the stored roast, even if tier ranges change later.
    tier: tierById(row.tier_id) ?? tierForScore(row.score),
    roast: row.roast,
    rank: index + 1,
  }
}

export async function getLeaderboard(
  pool: pg.Pool,
  { limit }: { limit: number },
): Promise<LeaderboardEntry[]> {
  // Pick each profile's latest score first, then drop unranked ones, so an older ranked score
  // never stands in for a newer unranked one.
  const { rows } = await pool.query<LeaderboardRow>(
    `SELECT github_username, score, tier_id, roast
     FROM (
       SELECT DISTINCT ON (s.user_id)
         s.user_id, p.github_username, s.score, s.tier_id, s.roast, s.ranked
       FROM scan_scores s
       JOIN profiles p ON p.id = s.user_id
       WHERE p.github_username IS NOT NULL
       ORDER BY s.user_id, s.created_at DESC, s.scan_id DESC
     ) AS latest
     WHERE ranked
     ORDER BY score ASC, github_username ASC, user_id ASC
     LIMIT $1`,
    [limit],
  )

  return rows.map(toLeaderboardEntry)
}
