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
    description: 'A perfectly green contribution graph, mostly README typo fixes.',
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

/** Score components in display order, with the most points each one can earn. */
export const SCORE_COMPONENTS: readonly { key: keyof ScoreBreakdown; label: string; max: number }[] = [
  { key: 'mergeRate', label: 'Merge rate', max: 35 },
  { key: 'reach', label: 'Reach & volume', max: 20 },
  { key: 'substance', label: 'Code substance', max: 20 },
  { key: 'hygiene', label: 'PR hygiene', max: 15 },
  { key: 'reviewReception', label: 'Review reception', max: 10 },
]

/** Bump when the scoring rules change, so stored scores can be recomputed. */
export const SCORING_VERSION = 2

/** PRs with a verdict needed before a profile is ranked and shown on the Wall. */
export const MIN_RANKED_VERDICTS = 3

export type ScoreFlagId = 'typo-farmer' | 'spam-burst' | 'self-merger' | 'ai-boilerplate'

export interface ScoreFlag {
  id: ScoreFlagId
  /** The evidence in plain words, e.g. "18 of 20 PRs change fewer than 10 lines". */
  reason: string
}

export interface ScoreCap {
  /** The highest score the profile could get while the flag applies. */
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
  // Added in scoring version 2. Version 1 scores do not have these fields.
  /** PRs merged by someone else, closed, or open for more than 30 days. */
  verdictCount?: number
  draftCount?: number
  staleOpenCount?: number
  selfMergedCount?: number
  docsOnlyCount?: number
  defaultTitleCount?: number
  linkedIssueCount?: number
  aiMarkerCount?: number
  botReviewCount?: number
  /** The sum of the breakdown before any cap. */
  rawScore?: number
  flags?: ScoreFlag[]
  cap?: ScoreCap | null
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
  /** False when there is too little evidence to rank the profile. Unranked profiles stay off the Wall. */
  ranked: boolean
  metrics: ScoreMetrics
}

export interface ScoreResultResponse {
  result: StoredScoreResult
}

export interface LeaderboardEntry extends ScoreResult {
  rank: number
}

export interface LeaderboardResponse {
  entries: LeaderboardEntry[]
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
