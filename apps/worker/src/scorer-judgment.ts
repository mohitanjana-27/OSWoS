import type { JudgeEvidence, JudgeSignal } from '@oswos/shared'
import { hygieneFrom, type PullRequestSignals } from './scorer-signals.js'

/**
 * Folds Jev's answers about one PR into the rules' measurements of it. Pure, so stored answers always give the
 * same result. Only confident answers count. An answer may lower a measurement on its own, but raising one needs
 * the code's own data to agree.
 */

export const CHANGE_KINDS = [
  'typo_or_wording',
  'formatting',
  'dependency_bump',
  'merge_noise',
  'docs_content',
  'tests',
  'config_or_ci',
  'bug_fix',
  'feature',
  'refactor',
] as const
export type ChangeKind = (typeof CHANGE_KINDS)[number]

export const MAINTAINER_RESPONSES = [
  'welcomed',
  'asked_for_changes',
  'declined_as_unwanted',
  'called_spam_or_low_effort',
  'called_ai_generated',
  'nothing_substantive',
] as const
export type MaintainerResponse = (typeof MAINTAINER_RESPONSES)[number]

/** Jev's answers about one PR. A missing field means the question was not asked or its answer was malformed. */
export interface PrJudgment {
  changeKind?: { probabilities: Partial<Record<ChangeKind, number>>; anyFits: number | null }
  /** The probability-weighted level, from 0 (explains nothing) to 3 (what changed and why), and its confidence. */
  explainsChange?: { score: number; confidence: number }
  templateOnly?: number
  unsupportedClaims?: number
  maintainerResponse?: { probabilities: Partial<Record<MaintainerResponse, number>> }
  practiceRepo?: number
}

/** A yes/no answer counts as yes above 0.7 and as no below 0.3, as TypeSafe suggests. In between, it is unsure. */
export const NOUL_YES = 0.7
export const NOUL_NO = 0.3
/** A choice counts when its top option has at least this probability. */
export const CHOICE_MIN = 0.6
/** A score counts at or above this confidence. */
export const SCORE_MIN_CONFIDENCE = 0.5
/** The highest level of the explains-change score. */
export const EXPLAINS_CHANGE_MAX = 3

// How much of its line-based substance each kind of change keeps.
const KIND_SUBSTANCE: Record<ChangeKind, number> = {
  typo_or_wording: 0.3,
  formatting: 0.3,
  dependency_bump: 0.35,
  merge_noise: 0.1,
  docs_content: 0.75,
  tests: 0.9,
  config_or_ci: 0.7,
  bug_fix: 1,
  feature: 1,
  refactor: 0.85,
}
const TRIVIAL_KINDS: ReadonlySet<ChangeKind> = new Set([
  'typo_or_wording',
  'formatting',
  'dependency_bump',
  'merge_noise',
])
/** Jev may call a PR trivial only when the code agrees it is fairly small. */
const TRIVIAL_KIND_MAX_LINES = 50
/** A small bug fix that links an issue and that someone else merged keeps at least this much substance. */
const SMALL_FIX_SUBSTANCE = 0.6
const PRACTICE_REPO_SUBSTANCE = 0.5
const UNSUPPORTED_CLAIMS_HYGIENE = 0.5
/** A description judged this much worse than its length suggests is reported as vague. */
const VAGUE_DROP = 0.25

export interface JudgedSignals {
  signals: PullRequestSignals
  /** What the answers changed, for the score card. */
  evidence: JudgeSignal[]
}

function top<T extends string>(
  probabilities: Partial<Record<T, number>> | undefined,
): { name: T; p: number } | null {
  let best: { name: T; p: number } | null = null
  for (const [name, p] of Object.entries(probabilities ?? {}) as [T, number][]) {
    if (best === null || p > best.p) best = { name, p }
  }
  return best
}

export interface DominantChangeKind {
  kind: ChangeKind
  count: number
  total: number
}

/** Returns the most common confident PR change kind when a clear pattern exists. */
export function dominantChangeKind(judgments: readonly PrJudgment[]): DominantChangeKind | null {
  const counts = new Map<ChangeKind, number>()
  let total = 0

  for (const judgment of judgments) {
    const kinds = judgment.changeKind
    const best = top(kinds?.probabilities)
    if (!kinds || !best || best.p < CHOICE_MIN || (kinds.anyFits ?? 1) < NOUL_NO) continue
    total += 1
    counts.set(best.name, (counts.get(best.name) ?? 0) + 1)
  }

  let winner: DominantChangeKind | null = null
  for (const [kind, count] of counts) {
    if (winner === null || count > winner.count) {
      winner = { kind, count, total }
    }
  }
  if (!winner || winner.count < 2) return null
  return winner
}

export function applyJudgment(rules: PullRequestSignals, judgment: PrJudgment): JudgedSignals {
  const pr = { ...rules }
  const evidence: JudgeSignal[] = []
  const merged = rules.state === 'MERGED'
  const acceptedByOthers = rules.verdict?.accepted === 1

  if ((judgment.practiceRepo ?? 0) >= NOUL_YES) {
    pr.practiceRepo = true
    pr.substance *= PRACTICE_REPO_SUBSTANCE
    evidence.push('practice-repo')
  }

  const kinds = judgment.changeKind
  const kind = top(kinds?.probabilities)
  if (kinds && kind && kind.p >= CHOICE_MIN && (kinds.anyFits ?? 1) >= NOUL_NO) {
    // Weigh every kind by its probability, so a split answer moves the score less than a clear one.
    let total = 0
    let kept = 0
    for (const [name, p] of Object.entries(kinds.probabilities) as [ChangeKind, number][]) {
      total += p
      kept += p * KIND_SUBSTANCE[name]
    }
    if (total > 0) pr.substance *= kept / total

    if (TRIVIAL_KINDS.has(kind.name) && rules.effectiveLines < TRIVIAL_KIND_MAX_LINES && !rules.trivial) {
      pr.trivial = true
      evidence.push('typo-or-trivial')
    }
    if (
      kind.name === 'bug_fix' &&
      rules.linkedIssue &&
      acceptedByOthers &&
      pr.substance < SMALL_FIX_SUBSTANCE
    ) {
      pr.substance = SMALL_FIX_SUBSTANCE
      evidence.push('small-bug-fix')
    }
  }

  let descriptionScore = rules.descriptionScore
  if ((judgment.templateOnly ?? 0) >= NOUL_YES && !rules.emptyDescription) {
    descriptionScore = 0
    pr.emptyDescription = true
    evidence.push('untouched-template')
  } else if (judgment.explainsChange && judgment.explainsChange.confidence >= SCORE_MIN_CONFIDENCE) {
    const judged = Math.min(1, Math.max(0, judgment.explainsChange.score / EXPLAINS_CHANGE_MAX))
    // Only lowers. The author writes the description, so nothing in code can confirm a better rating.
    if (judged < descriptionScore) descriptionScore = judged
    if (rules.descriptionScore - descriptionScore >= VAGUE_DROP) evidence.push('vague-description')
  }
  pr.descriptionScore = descriptionScore
  pr.hygiene = hygieneFrom(descriptionScore, rules.linkedIssue, rules.defaultTitle)

  if ((judgment.unsupportedClaims ?? 0) >= NOUL_YES && !pr.emptyDescription) {
    pr.unsupportedClaims = true
    pr.hygiene *= UNSUPPORTED_CLAIMS_HYGIENE
    evidence.push('unsupported-claims')
  }

  const response = top(judgment.maintainerResponse?.probabilities)
  if (response && response.p >= CHOICE_MIN) {
    if (response.name === 'welcomed' && acceptedByOthers) {
      pr.reviewOutcome = 1
    } else if (!merged && response.name === 'declined_as_unwanted') {
      pr.reviewOutcome = Math.min(rules.reviewOutcome ?? 1, 0.2)
      evidence.push('maintainer-declined')
    } else if (
      !merged &&
      (response.name === 'called_spam_or_low_effort' || response.name === 'called_ai_generated')
    ) {
      pr.reviewOutcome = 0
      pr.maintainerFlagged = true
      evidence.push('maintainer-flagged')
    }
  }

  return { signals: pr, evidence }
}

const prs = (n: number) => (n === 1 ? '1 PR' : `${n} PRs`)

const EVIDENCE_LABELS: Record<JudgeSignal, (n: number) => string> = {
  'maintainer-flagged': (n) => `Maintainers called ${prs(n)} spam, low-effort or AI-generated`,
  'maintainer-declined': (n) => `Maintainers declined ${prs(n)} as unwanted`,
  'practice-repo': (n) => `${prs(n)} went to practice repositories`,
  'typo-or-trivial': (n) =>
    n === 1
      ? '1 PR looks like a typo, formatting, dependency or merge-only change'
      : `${n} PRs look like typo, formatting, dependency or merge-only changes`,
  'unsupported-claims': (n) =>
    `${n} PR ${n === 1 ? 'description claims' : 'descriptions claim'} changes the files don't show`,
  'untouched-template': (n) =>
    `${n} PR ${n === 1 ? 'description is' : 'descriptions are'} only template placeholders`,
  'vague-description': (n) =>
    `${n} PR ${n === 1 ? "description doesn't" : "descriptions don't"} explain the change`,
  'small-bug-fix': (n) =>
    n === 1
      ? '1 small PR is a bug fix that links an issue and was merged'
      : `${n} small PRs are bug fixes that link an issue and were merged`,
}
const EVIDENCE_ORDER = Object.keys(EVIDENCE_LABELS) as JudgeSignal[]
const EVIDENCE_EXAMPLES = 5

/** Groups what the answers changed into one line per signal, with a few example PRs. */
export function summarizeEvidence(judged: readonly JudgedSignals[]): JudgeEvidence[] {
  const bySignal = new Map<JudgeSignal, PullRequestSignals[]>()
  for (const { signals, evidence } of judged) {
    for (const signal of evidence) bySignal.set(signal, [...(bySignal.get(signal) ?? []), signals])
  }
  return EVIDENCE_ORDER.filter((signal) => bySignal.has(signal)).map((signal) => {
    const list = bySignal.get(signal) ?? []
    return {
      signal,
      label: EVIDENCE_LABELS[signal](list.length),
      prs: list.slice(0, EVIDENCE_EXAMPLES).map(({ url, title }) => ({ url, title })),
    }
  })
}
