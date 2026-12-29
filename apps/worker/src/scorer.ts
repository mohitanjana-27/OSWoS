import {
  JUDGE_SCORE_LIMIT,
  MIN_RANKED_VERDICTS,
  SCORE_COMPONENTS,
  tierForScore,
  type JudgeSummary,
  type ScoreBreakdown,
  type ScoreCap,
  type ScoreMetrics,
  type Tier,
} from '@oswos/shared'
import { detectFlags, type DetectedFlag } from './scorer-flags.js'
import {
  applyJudgment,
  dominantChangeKind,
  summarizeEvidence,
  type DominantChangeKind,
  type JudgedSignals,
  type PrJudgment,
} from './scorer-judgment.js'
import { pickRoast } from './scorer-roast.js'
import {
  extractSignals,
  summarizeProfile,
  type ProfileStats,
  type PullRequestSignals,
  type ScorablePullRequest,
} from './scorer-signals.js'

export type { ScorablePullRequest } from './scorer-signals.js'

export interface ComputedScore {
  score: number
  tier: Tier
  roast: string
  /** False when too few PRs have a verdict to rank the profile. */
  ranked: boolean
  metrics: ScoreMetrics
}

export interface ScoreJudge {
  mode: 'shadow' | 'on'
  /** Model and question set, e.g. "jev-1.16.0/q1". */
  version: string
  /** Jev's stored answers, by GitHub PR ID. PRs without answers are scored by the rules alone. */
  judgments: ReadonlyMap<string, PrJudgment>
}

export interface ScoreOptions {
  /** Login of the scanned user, used when a PR has no author login. */
  username?: string | null
  /** Scoring time in milliseconds. Defaults to now. */
  now?: number
  /** Jev's answers. Without them the score is rules-only. */
  judge?: ScoreJudge | null
}

type Parts = Record<keyof ScoreBreakdown, number>

// Every average is pulled toward PRIOR as if PRIOR_WEIGHT typical PRs were added.
// One perfect PR then earns (1 + 1.5) / (1 + 3) = 0.63 of a component instead of all of it.
const PRIOR = 0.5
const PRIOR_WEIGHT = 3
// In the substance average a PR weighs from 0.5 (empty) to 1 (about 60 lines or more), in step with its
// substance. Extra small fixes barely lower the average, and adding lines to a small PR never does.
const MIN_SUBSTANCE_WEIGHT = 0.5
const BREADTH_SCALE = 2
const VOLUME_SCALE = 6

function shrink(sum: number, weight: number): number {
  return (sum + PRIOR * PRIOR_WEIGHT) / (weight + PRIOR_WEIGHT)
}

/** Grows from 0 toward 1, with each extra unit adding less than the one before. */
function saturate(value: number, scale: number): number {
  return 1 - Math.exp(-value / scale)
}

/** Each component as a share of its maximum, from 0 to 1. */
function componentShares(signals: PullRequestSignals[]): Parts {
  let accepted = 0
  let verdictWeight = 0
  let substance = 0
  let substanceWeight = 0
  let hygiene = 0
  let review = 0
  let reviewedPrs = 0
  let volume = 0
  const acceptedRepos = new Map<string, number>()

  for (const pr of signals) {
    if (pr.verdict) {
      accepted += pr.verdict.accepted
      verdictWeight += pr.verdict.weight
    }
    const weight = MIN_SUBSTANCE_WEIGHT + (1 - MIN_SUBSTANCE_WEIGHT) * pr.substance
    substance += pr.substance * weight
    substanceWeight += weight
    hygiene += pr.hygiene
    if (pr.reviewOutcome !== null) {
      review += pr.reviewOutcome
      reviewedPrs += 1
    }
    // Reach only counts work that someone else merged, outside practice repositories.
    if (pr.verdict?.accepted === 1 && !pr.practiceRepo) {
      volume += pr.substance
      acceptedRepos.set(pr.repository, Math.max(acceptedRepos.get(pr.repository) ?? 0, pr.repoWeight))
    }
  }

  let breadth = 0
  for (const weight of acceptedRepos.values()) breadth += weight

  return {
    mergeRate: shrink(accepted, verdictWeight),
    reach: 0.5 * saturate(breadth, BREADTH_SCALE) + 0.5 * saturate(volume, VOLUME_SCALE),
    substance: shrink(substance, substanceWeight),
    hygiene: shrink(hygiene, signals.length),
    reviewReception: shrink(review, reviewedPrs),
  }
}

/** Rounds each part so that the parts add up to the rounded total (largest remainder method). */
export function roundParts(parts: Parts): Parts {
  const keys = SCORE_COMPONENTS.map(({ key }) => key)
  const rounded = Object.fromEntries(keys.map((key) => [key, Math.floor(parts[key])])) as Parts
  let total = 0
  let floors = 0
  for (const key of keys) {
    total += parts[key]
    floors += rounded[key]
  }
  const byRemainder = [...keys].sort(
    (a, b) => parts[b] - rounded[b] - (parts[a] - rounded[a]) || keys.indexOf(a) - keys.indexOf(b),
  )
  for (let i = 0; i < Math.round(total) - floors; i += 1) rounded[byRemainder[i]] += 1
  return rounded
}

interface Evaluation {
  signals: PullRequestSignals[]
  stats: ProfileStats
  flags: DetectedFlag[]
  breakdown: Parts
  rawScore: number
  cap: ScoreCap | null
  score: number
}

/** Scores PRs that are not drafts: components, flags and caps. */
function evaluate(signals: PullRequestSignals[]): Evaluation {
  const stats = summarizeProfile(signals)
  const flags = detectFlags(stats)
  const shares = signals.length > 0 ? componentShares(signals) : null
  const breakdown = roundParts(
    Object.fromEntries(
      SCORE_COMPONENTS.map(({ key, max }) => [key, shares ? shares[key] * max : 0]),
    ) as Parts,
  )
  let rawScore = 0
  for (const { key } of SCORE_COMPONENTS) rawScore += breakdown[key]

  let cap: ScoreCap | null = null
  for (const flag of flags) {
    if (flag.cap !== null && rawScore > flag.cap && (cap === null || flag.cap < cap.limit)) {
      cap = { limit: flag.cap, flag: flag.id, reason: flag.reason }
    }
  }
  return { signals, stats, flags, breakdown, rawScore, cap, score: cap ? cap.limit : rawScore }
}

function metricsFor({ signals, stats, flags, breakdown, rawScore, cap }: Evaluation, draftCount: number) {
  let lines = 0
  let approvedReviews = 0
  let changesRequestedReviews = 0
  let botReviewCount = 0
  for (const pr of signals) {
    lines += pr.effectiveLines
    approvedReviews += pr.approvedReviews
    changesRequestedReviews += pr.changesRequestedReviews
    botReviewCount += pr.botReviews
  }

  const metrics: ScoreMetrics = {
    prCount: stats.prCount,
    mergedCount: stats.mergedCount,
    closedCount: stats.closedCount,
    openCount: signals.filter((pr) => pr.state === 'OPEN').length,
    uniqueRepos: new Set(signals.map((pr) => pr.repository)).size,
    mergeRate: Math.round(stats.mergeRate * 1000) / 1000,
    avgLinesChanged: signals.length > 0 ? Math.round(lines / signals.length) : 0,
    tinyPrCount: stats.trivialCount,
    emptyDescriptionCount: stats.emptyDescriptionCount,
    approvedReviews,
    changesRequestedReviews,
    breakdown,
    verdictCount: stats.verdictCount,
    draftCount,
    staleOpenCount: stats.staleOpenCount,
    selfMergedCount: stats.selfMergedCount,
    docsOnlyCount: stats.docsOnlyCount,
    defaultTitleCount: stats.defaultTitleCount,
    linkedIssueCount: stats.linkedIssueCount,
    aiMarkerCount: stats.aiMarkerCount,
    botReviewCount,
    rawScore,
    flags: flags.map(({ id, reason }) => ({ id, reason })),
    cap,
  }
  return metrics
}

export function scorePullRequests(
  pullRequests: ScorablePullRequest[],
  { username, now = Date.now(), judge = null }: ScoreOptions = {},
): ComputedScore {
  const all = pullRequests.map((pr) => extractSignals(pr, { username, now }))
  // Drafts are unfinished, so they are not judged.
  const signals = all.filter((pr) => !pr.draft)
  const draftCount = all.length - signals.length
  const rules = evaluate(signals)
  // Jev's answers never change a verdict, so ranking always follows the rules.
  const ranked = rules.stats.verdictCount >= MIN_RANKED_VERDICTS

  function finish(
    evaluation: Evaluation,
    score: number,
    summary?: JudgeSummary,
    dominantKind?: DominantChangeKind | null,
  ): ComputedScore {
    const tier = tierForScore(score)
    const metrics = metricsFor(evaluation, draftCount)
    if (summary) metrics.judge = summary
    return {
      score,
      tier,
      roast: pickRoast({
        stats: evaluation.stats,
        draftCount,
        flags: evaluation.flags,
        tier,
        ranked,
        uniqueRepos: metrics.uniqueRepos,
        avgLinesChanged: metrics.avgLinesChanged,
        dominantKind,
      }),
      ranked,
      metrics,
    }
  }

  if (!judge) return finish(rules, rules.score)

  const judged: JudgedSignals[] = signals.map((pr) => {
    const judgment = judge.judgments.get(pr.githubId)
    return judgment ? applyJudgment(pr, judgment) : { signals: pr, evidence: [] }
  })
  const hybrid = evaluate(judged.map(({ signals: pr }) => pr))
  // Answers can be wrong, so they may move the score only so far from what the rules found.
  const hybridScore = Math.min(
    rules.score + JUDGE_SCORE_LIMIT,
    Math.max(rules.score - JUDGE_SCORE_LIMIT, hybrid.score),
  )
  const summary: JudgeSummary = {
    mode: judge.mode,
    version: judge.version,
    judgedPrs: signals.filter((pr) => judge.judgments.has(pr.githubId)).length,
    prCount: signals.length,
    rulesScore: rules.score,
    hybridScore,
    unlimitedScore: hybrid.score,
    evidence: summarizeEvidence(judged),
  }
  const dominantKind = dominantChangeKind(
    signals.flatMap((pr) => {
      const judgment = judge.judgments.get(pr.githubId)
      return judgment ? [judgment] : []
    }),
  )
  // Shadow mode records what the hybrid score would be, but keeps the rules-only score.
  return judge.mode === 'on'
    ? finish(hybrid, hybridScore, summary, dominantKind)
    : finish(rules, rules.score, summary)
}
