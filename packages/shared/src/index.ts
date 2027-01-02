export type Platform = 'github' | 'linkedin'

export interface Profile {
  platform: Platform
  username: string
}

export interface Tier {
  id: string
  name: string
  min: number
  max: number
  color: string
  description: string
}

export const TIERS: Tier[] = [
  {
    id: 'npc',
    name: 'NPC',
    min: 0,
    max: 20,
    color: '#71717a',
    description: 'Exists. Has a profile picture. That is the whole story.',
  },
  {
    id: 'tutorial-hell',
    name: 'Tutorial Hell Resident',
    min: 21,
    max: 40,
    color: '#f97316',
    description: 'Seventeen todo apps, zero of them finished.',
  },
  {
    id: 'slop-master',
    name: 'Professional Slop Master',
    min: 41,
    max: 60,
    color: '#ff3b5c',
    description: 'Ships fast, reads never. "Generated with AI" in every commit.',
  },
  {
    id: 'commit-farmer',
    name: 'Commit Farmer',
    min: 61,
    max: 80,
    color: '#eab308',
    description: 'Steady green squares — mostly small fixes, chores, or concentrated in a few repos.',
  },
  {
    id: 'actual-dev',
    name: 'Actual Developer',
    min: 81,
    max: 100,
    color: '#b6ff3b',
    description: 'Real code, real users, real issues closed. Suspicious.',
  },
]

export function tierForScore(score: number): Tier {
  const clamped = Math.max(0, Math.min(100, Math.round(score)))
  return TIERS.find((t) => clamped >= t.min && clamped <= t.max) ?? TIERS[0]
}

export function tierById(id: string): Tier | undefined {
  return TIERS.find((t) => t.id === id)
}

export interface ScoreBreakdown {
  mergeRate: number
  reach: number
  substance: number
  hygiene: number
  reviewReception: number
}

export const SCORE_COMPONENTS: readonly { key: keyof ScoreBreakdown; label: string; max: number }[] = [
  { key: 'mergeRate', label: 'Merge rate', max: 35 },
  { key: 'reach', label: 'Reach & volume', max: 20 },
  { key: 'substance', label: 'Code substance', max: 20 },
  { key: 'hygiene', label: 'PR hygiene', max: 15 },
  { key: 'reviewReception', label: 'Review reception', max: 10 },
]

export const SCORING_VERSION = 4

export const MIN_RANKED_VERDICTS = 3

export type ScoreFlagId =
  'typo-farmer' | 'spam-burst' | 'self-merger' | 'ai-boilerplate' | 'maintainer-flagged' | 'practice-repos'

export const JUDGE_SCORE_LIMIT = 10

export type JudgeMode = 'off' | 'shadow' | 'on'

export type JudgeSignal =
  | 'typo-or-trivial'
  | 'small-bug-fix'
  | 'vague-description'
  | 'untouched-template'
  | 'unsupported-claims'
  | 'maintainer-flagged'
  | 'maintainer-declined'
  | 'practice-repo'

export interface JudgeEvidence {
  signal: JudgeSignal

  label: string

  prs: { url: string | null; title: string }[]
}

export interface JudgeSummary {
  mode: 'shadow' | 'on'

  version: string

  judgedPrs: number
  prCount: number
  rulesScore: number

  hybridScore: number

  unlimitedScore: number
  evidence: JudgeEvidence[]
}

export interface ScoreFlag {
  id: ScoreFlagId

  reason: string
}

export interface ScoreCap {
  limit: number
  flag: ScoreFlagId
  reason: string
}

export interface ScoreMetrics {
  prCount: number
  mergedCount: number
  closedCount: number
  openCount: number
  uniqueRepos: number
  mergeRate: number
  avgLinesChanged: number
  tinyPrCount: number
  emptyDescriptionCount: number
  approvedReviews: number
  changesRequestedReviews: number
  breakdown: ScoreBreakdown

  verdictCount?: number
  draftCount?: number
  staleOpenCount?: number
  selfMergedCount?: number
  docsOnlyCount?: number
  defaultTitleCount?: number
  linkedIssueCount?: number
  aiMarkerCount?: number
  botReviewCount?: number

  rawScore?: number
  flags?: ScoreFlag[]
  cap?: ScoreCap | null

  judge?: JudgeSummary
}

export interface ScoreResult {
  profile: Profile
  score: number
  tier: Tier
  roast: string
}

export interface StoredScoreResult extends ScoreResult {
  scanId: string
  scoredAt: string

  ranked: boolean
  metrics: ScoreMetrics
}

export interface ScoreResultResponse {
  result: StoredScoreResult
}

export interface LeaderboardEntry extends ScoreResult {
  rank: number
}

export interface ProvisionalLeaderboardEntry extends ScoreResult {
  prCount: number
}

export interface LeaderboardResponse {
  entries: LeaderboardEntry[]
  provisional: ProvisionalLeaderboardEntry[]
}

export interface HealthResponse {
  status: 'ok' | 'error'
  db: 'up' | 'down'
  timestamp: string
}

export interface AuthUser {
  id: string
  githubId: number
  githubUsername: string
  name: string
  image: string | null
}

export interface MeResponse {
  user: AuthUser
}

export type ScanStatus = 'pending' | 'running' | 'done' | 'failed'

export interface Scan {
  id: string
  status: ScanStatus
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface ScanResponse {
  scan: Scan
}

export const SCAN_QUEUE_NAME = 'oswos-pr-ingestion'
export const SCAN_JOB_NAME = 'scan-user'

export interface ScanJobData {
  scanId: string
  userId: string
}
