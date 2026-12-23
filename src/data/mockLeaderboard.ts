import { tierForScore } from '../lib/tiers'
import type { LeaderboardEntry, Platform } from '../types'

const RAW: [Platform, string, number, string][] = [
  ['github', 'vibe-coder-9000', 12, 'Prompted a CRUD app, called it a startup.'],
  ['linkedin', 'thought-leader-xyz', 18, 'Agrees with their own posts.'],
  ['github', 'todo-app-enjoyer', 27, 'Todo app #18 in progress.'],
  ['linkedin', 'ai-ninja-rockstar', 44, 'Three AI certs, zero commits.'],
  ['github', 'readme-gardener', 66, 'Fixed a typo. Again.'],
  ['github', 'quiet-maintainer', 91, 'Mysteriously keeps the internet running.'],
]

export const MOCK_LEADERBOARD: LeaderboardEntry[] = RAW.map(([platform, username, score, roast]) => ({
  profile: { platform, username },
  score,
  tier: tierForScore(score),
  roast,
}))
  .sort((a, b) => a.score - b.score)
  .map((e, i) => ({ ...e, rank: i + 1 }))
