/**
 * Per-PR measurements for the scorer, and the profile counts built from them.
 * Everything here is a pure function of its input.
 */

export interface ScorableReview {
  author: { login: string; __typename?: string } | null
  state: string
  submittedAt: string | null
}

export interface ScorableFile {
  path: string
  additions: number
  deletions: number
}

/** The PR fields the scorer reads. Optional fields are missing from PRs stored before scoring version 2. */
export interface ScorablePullRequest {
  githubId: string
  repository: string
  url?: string | null
  title: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  description: string | null
  additions: number
  deletions: number
  createdAt: string
  reviews: ScorableReview[]
  changedFiles?: number | null
  isDraft?: boolean | null
  authorLogin?: string | null
  mergedByLogin?: string | null
  authorAssociation?: string | null
  repositoryStars?: number | null
  closingIssueCount?: number | null
  files?: ScorableFile[] | null
}

export interface SignalOptions {
  /** Login of the scanned user, used when a PR has no author login. */
  username?: string | null
  /** Scoring time in milliseconds. Decides which open PRs are stale. */
  now: number
}

export interface PullRequestSignals {
  githubId: string
  title: string
  url: string | null
  repository: string
  owner: string
  state: ScorablePullRequest['state']
  draft: boolean
  createdAt: number
  /** Additions plus deletions, as GitHub reports them. */
  lines: number
  /** Lines outside lockfiles, generated, vendored and snapshot files. */
  effectiveLines: number
  docsOnly: boolean
  trivial: boolean
  /** From 0 to 1. */
  substance: number
  emptyDescription: boolean
  /** How well the description explains the change, from 0 to 1. The rules judge it by length. */
  descriptionScore: number
  linkedIssue: boolean
  defaultTitle: boolean
  aiMarker: boolean
  /** From 0 to 1. */
  hygiene: number
  // Set only from Jev's answers. Always false in a rules-only score.
  /** The description claims changes the files don't show. */
  unsupportedClaims: boolean
  /** A practice repository where anyone opens PRs to learn GitHub. */
  practiceRepo: boolean
  /** Maintainers called the PR spam, low-effort or AI-generated. */
  maintainerFlagged: boolean
  selfMerged: boolean
  /** How much the repository counts toward reach: more for popular repos, less for the author's own org. */
  repoWeight: number
  /** The PR's effect on the merge rate, or null while it has no verdict. */
  verdict: { accepted: number; weight: number } | null
  stale: boolean
  /** From 0 to 1, based on human reviews only. Null when nobody else reviewed the PR. */
  reviewOutcome: number | null
  approvedReviews: number
  changesRequestedReviews: number
  unresolvedChangesRequested: boolean
  botReviews: number
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Open PRs older than this count against the merge rate. */
export const STALE_AFTER_MS = 30 * DAY_MS
/** A stale open PR counts as half a rejection. */
const STALE_VERDICT_WEIGHT = 0.5
// A spam burst: at least 10 PRs opened within 48 hours, to repos of at least 8 owners, under 30% merged.
const BURST_WINDOW_MS = 2 * DAY_MS
const BURST_MIN_PRS = 10
const BURST_MIN_OWNERS = 8
const BURST_MAX_MERGED_SHARE = 0.3

/** Below this many effective lines, a PR is tiny. Docs-only PRs get a higher limit. */
export const TRIVIAL_LINES = 10
const TRIVIAL_DOCS_LINES = 20
const DOCS_ONLY_SUBSTANCE = 0.7
const DEFAULT_TITLE_HYGIENE = 0.7
const UNLINKED_HYGIENE = 0.9
const LINKED_ISSUE_HYGIENE = 0.8
const INTERNAL_REPO_WEIGHT = 0.5
const UNKNOWN_STARS_WEIGHT = 0.7

type Point = readonly [x: number, y: number]

/** Linear interpolation through points sorted by x, flat beyond both ends. */
export function interpolate(points: readonly Point[], x: number): number {
  if (x <= points[0][0]) return points[0][1]
  for (let i = 1; i < points.length; i += 1) {
    const [x1, y1] = points[i]
    if (x === x1) return y1
    if (x < x1) {
      const [x0, y0] = points[i - 1]
      return y0 + (y1 - y0) * ((x - x0) / (x1 - x0))
    }
  }
  return points[points.length - 1][1]
}

const logLines = (lines: number) => Math.log10(1 + Math.max(0, lines))

// [lines, factor], interpolated on a log scale so 5 to 10 lines matters about as much as 50 to 100.
const SUBSTANCE_POINTS: Point[] = [
  [0, 0],
  [2, 0.15],
  [10, 0.55],
  [30, 0.85],
  [60, 1],
  [800, 1],
  [2500, 0.85],
  [8000, 0.65],
]
const SUBSTANCE_CURVE = SUBSTANCE_POINTS.map(([lines, factor]): Point => [logLines(lines), factor])

/** How substantial a change of this many lines is, from 0 to 1. */
export function substanceFactor(lines: number): number {
  return interpolate(SUBSTANCE_CURVE, logLines(lines))
}

// [characters, factor] for the cleaned description.
const DESCRIPTION_CURVE: Point[] = [
  [0, 0],
  [10, 0.2],
  [40, 0.6],
  [120, 1],
]

/** Credit for a cleaned description of this many characters, from 0 to 1. */
export function descriptionFactor(length: number): number {
  return interpolate(DESCRIPTION_CURVE, length)
}

// Lockfiles whose names do not end in .lock.
const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'bun.lockb',
  'go.sum',
  'packages.lock.json',
  'gradle.lockfile',
  'package.resolved',
])
const GENERATED_PATH =
  /(?:^|\/)(?:node_modules|vendor|third_party|dist|__snapshots__)\/|\.(?:lock|snap|map|min\.js|min\.css)$/i
const DOCS_PATH = /(?:^|\/)docs?\/|\.(?:md|mdx|markdown|rst|adoc|asciidoc)$/i
const DOCS_NAME =
  /^(?:readme|license|licence|authors|contributors|codeowners|notice|changelog|changes|history)(?:\.(?:md|txt|rst|adoc))?$/i

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** Lockfiles, build output, vendored code, snapshots and source maps. */
export function isGeneratedFile(path: string): boolean {
  return LOCKFILE_NAMES.has(baseName(path).toLowerCase()) || GENERATED_PATH.test(path)
}

export function isDocsFile(path: string): boolean {
  return DOCS_PATH.test(path) || DOCS_NAME.test(baseName(path))
}

const TEST_PATH =
  /(?:^|\/)(?:tests?|__tests__|spec|specs)\/|[._-](?:test|spec)s?\.[a-z0-9]+$|(?:^|\/)test_[^/]+$/i

export function isTestFile(path: string): boolean {
  return TEST_PATH.test(path)
}

const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g
const HEADING_LINE = /^ {0,3}#{1,6}(?:\s|$)/
const CHECKBOX_LINE = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]?\]/
const RULE_LINE = /^\s*(?:[-*_]\s*){3,}$/
// Explicit credits only, such as "Generated with Claude Code". Writing style is not a reliable signal.
const AI_MARKER =
  /\b(?:generated|written|created|authored)\s+(?:with|by|using)\s+\[?(?:github\s+)?(?:claude|chat\s?gpt|gpt-?\d|copilot|cursor|codex|gemini|devin|aider|windsurf|openhands|an?\s+ai\b|ai\b)|co-authored-by:.*\b(?:claude|copilot|chatgpt|cursor|devin|codex|gemini)\b/i
const ISSUE_REFERENCE = /(?:^|[\s(])(?:[\w.-]+\/[\w.-]+)?#\d+\b|github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+/i
// GitHub's web-editor defaults ("Update README.md") and one-word titles.
const DEFAULT_TITLE =
  /^(?:(?:update|create|delete)\s+\S+\.[a-z0-9]{1,8}|add files via upload|patch[- ]?\d+|updates?|fix(?:es)?|changes?|test(?:ing)?|wip|edits?|minor)$/i

export interface CleanDescription {
  /** The description without HTML comments, headings, checkboxes, rules and AI credits. */
  text: string
  aiMarker: boolean
}

/** Strips PR-template scaffolding so only what the author wrote is measured. */
export function cleanDescription(description: string | null | undefined): CleanDescription {
  let aiMarker = false
  const kept: string[] = []
  for (const line of (description ?? '').replace(HTML_COMMENT, '\n').split(/\r?\n/)) {
    if (AI_MARKER.test(line)) {
      aiMarker = true
    } else if (!HEADING_LINE.test(line) && !CHECKBOX_LINE.test(line) && !RULE_LINE.test(line)) {
      kept.push(line)
    }
  }
  return { text: kept.join(' ').replace(/\s+/g, ' ').trim(), aiMarker }
}

export function isDefaultTitle(title: string): boolean {
  return DEFAULT_TITLE.test(title.trim())
}

/** Whether a cleaned description, or GitHub's closing-issue links, point at an issue. */
export function linksIssue(text: string, closingIssueCount: number | null | undefined): boolean {
  return (closingIssueCount ?? 0) > 0 || ISSUE_REFERENCE.test(text)
}

/** Hygiene from how well the description explains the change, issue links and the title. */
export function hygieneFrom(descriptionScore: number, linkedIssue: boolean, defaultTitle: boolean): number {
  return (
    (linkedIssue ? Math.max(LINKED_ISSUE_HYGIENE, descriptionScore) : UNLINKED_HYGIENE * descriptionScore) *
    (defaultTitle ? DEFAULT_TITLE_HYGIENE : 1)
  )
}

function isBot(author: ScorableReview['author']): boolean {
  return author?.__typename === 'Bot' || /\[bot\]$/i.test(author?.login ?? '')
}

function reviewTime(review: ScorableReview): number {
  const time = Date.parse(review.submittedAt ?? '')
  return Number.isNaN(time) ? 0 : time
}

interface ReviewSummary {
  outcome: number | null
  approved: number
  changesRequested: number
  /** A human reviewer's final decision on an unmerged PR was a change request. */
  blocked: boolean
  bots: number
}

/**
 * Scores the PR once, from each human reviewer's final decision. A comment does not undo an approval or
 * a change request, and dismissed reviews no longer count.
 */
function summarizeReviews(reviews: ScorableReview[], author: string | null, merged: boolean): ReviewSummary {
  const decisions = new Map<string, string>()
  let approved = 0
  let changesRequested = 0
  let bots = 0
  const ordered = reviews
    .map((review, index) => ({ review, index }))
    .sort((a, b) => reviewTime(a.review) - reviewTime(b.review) || a.index - b.index)

  for (const { review, index } of ordered) {
    const login = review.author?.login?.toLowerCase() ?? null
    if (review.state === 'PENDING' || (author !== null && login === author)) continue
    if (isBot(review.author)) {
      bots += 1
      continue
    }
    const reviewer = login ?? `deleted-user-${index}`
    if (review.state === 'APPROVED') {
      approved += 1
      decisions.set(reviewer, review.state)
    } else if (review.state === 'CHANGES_REQUESTED') {
      changesRequested += 1
      decisions.set(reviewer, review.state)
    } else if (review.state === 'COMMENTED' && !decisions.has(reviewer)) {
      decisions.set(reviewer, review.state)
    }
  }

  const states = [...decisions.values()]
  let outcome: number | null = null
  let blocked = false
  if (states.length > 0) {
    if (merged) {
      // Changes requested and then merged is a normal review, so it scores like an approval.
      outcome = states.some((state) => state !== 'COMMENTED') ? 1 : 0.85
    } else if (states.includes('CHANGES_REQUESTED')) {
      outcome = 0.2
      blocked = true
    } else {
      outcome = states.includes('APPROVED') ? 0.75 : 0.5
    }
  }
  return { outcome, approved, changesRequested, blocked, bots }
}

function repositoryWeight(stars: number | null | undefined, internal: boolean): number {
  const popularity =
    typeof stars === 'number' && Number.isFinite(stars)
      ? 0.4 + 0.6 * Math.min(1, Math.log10(1 + Math.max(0, stars)) / 3)
      : UNKNOWN_STARS_WEIGHT
  return popularity * (internal ? INTERNAL_REPO_WEIGHT : 1)
}

function changedLines(pr: ScorablePullRequest): { lines: number; effectiveLines: number; docsOnly: boolean } {
  const lines = Math.max(0, pr.additions) + Math.max(0, pr.deletions)
  const files = pr.files ?? []
  if (files.length === 0) return { lines, effectiveLines: lines, docsOnly: false }

  let generatedLines = 0
  let sourceFiles = 0
  let docsFiles = 0
  for (const file of files) {
    if (isGeneratedFile(file.path)) {
      generatedLines += Math.max(0, file.additions) + Math.max(0, file.deletions)
    } else {
      sourceFiles += 1
      if (isDocsFile(file.path)) docsFiles += 1
    }
  }
  // GitHub lists at most 100 files. Without the full list, a PR cannot be called docs-only.
  const complete = typeof pr.changedFiles !== 'number' || files.length >= pr.changedFiles
  return {
    lines,
    effectiveLines: Math.max(0, lines - generatedLines),
    docsOnly: complete && sourceFiles > 0 && docsFiles === sourceFiles,
  }
}

export function extractSignals(
  pr: ScorablePullRequest,
  { username, now }: SignalOptions,
): PullRequestSignals {
  const repository = pr.repository.toLowerCase()
  const author = (pr.authorLogin ?? username ?? null)?.toLowerCase() ?? null
  const draft = pr.isDraft === true
  const createdAt = Date.parse(pr.createdAt)
  const merged = pr.state === 'MERGED'
  const selfMerged = merged && author !== null && pr.mergedByLogin?.toLowerCase() === author
  const stale = pr.state === 'OPEN' && !draft && now - createdAt > STALE_AFTER_MS

  let verdict: PullRequestSignals['verdict'] = null
  if (!draft) {
    // A PR the author merged themselves says nothing about whether others accept their work.
    if (merged) verdict = selfMerged ? null : { accepted: 1, weight: 1 }
    else if (pr.state === 'CLOSED') verdict = { accepted: 0, weight: 1 }
    else if (stale) verdict = { accepted: 0, weight: STALE_VERDICT_WEIGHT }
  }

  const { lines, effectiveLines, docsOnly } = changedLines(pr)
  const trivial = effectiveLines < TRIVIAL_LINES || (docsOnly && effectiveLines < TRIVIAL_DOCS_LINES)

  const { text, aiMarker } = cleanDescription(pr.description)
  const linkedIssue = linksIssue(text, pr.closingIssueCount)
  const defaultTitle = isDefaultTitle(pr.title)
  const descriptionScore = descriptionFactor(text.length)

  const internal = pr.authorAssociation === 'MEMBER' || pr.authorAssociation === 'OWNER'
  const reviews = summarizeReviews(pr.reviews, author, merged)

  return {
    githubId: pr.githubId,
    title: pr.title,
    url: pr.url ?? null,
    repository,
    owner: repository.split('/')[0],
    state: pr.state,
    draft,
    createdAt,
    lines,
    effectiveLines,
    docsOnly,
    trivial,
    substance: substanceFactor(effectiveLines) * (docsOnly ? DOCS_ONLY_SUBSTANCE : 1),
    emptyDescription: text.length === 0,
    descriptionScore,
    linkedIssue,
    defaultTitle,
    aiMarker,
    hygiene: hygieneFrom(descriptionScore, linkedIssue, defaultTitle),
    unsupportedClaims: false,
    practiceRepo: false,
    maintainerFlagged: false,
    selfMerged,
    repoWeight: repositoryWeight(pr.repositoryStars, internal),
    verdict,
    stale,
    reviewOutcome: reviews.outcome,
    approvedReviews: reviews.approved,
    changesRequestedReviews: reviews.changesRequested,
    // Only settled PRs: an open PR with a change request may still land.
    unresolvedChangesRequested: reviews.blocked && (pr.state === 'CLOSED' || stale),
    botReviews: reviews.bots,
  }
}

export interface Burst {
  count: number
  owners: number
  merged: number
}

/**
 * The largest spam burst, or null if there is none. Every run of PRs opened within 48 hours is checked,
 * so a busy stretch of merged PRs cannot hide a burst before or after it.
 */
export function findSpamBurst(signals: PullRequestSignals[]): Burst | null {
  const dated = signals.filter((s) => Number.isFinite(s.createdAt)).sort((a, b) => a.createdAt - b.createdAt)
  let largest: Burst | null = null
  for (let start = 0; start < dated.length; start += 1) {
    const owners = new Set<string>()
    let merged = 0
    for (let end = start; end < dated.length; end += 1) {
      if (dated[end].createdAt - dated[start].createdAt > BURST_WINDOW_MS) break
      owners.add(dated[end].owner)
      if (dated[end].state === 'MERGED') merged += 1
      const count = end - start + 1
      const burst =
        count >= BURST_MIN_PRS && owners.size >= BURST_MIN_OWNERS && merged / count < BURST_MAX_MERGED_SHARE
      if (burst && (largest === null || count > largest.count)) {
        largest = { count, owners: owners.size, merged }
      }
    }
  }
  return largest
}

export interface ProfileStats {
  prCount: number
  mergedCount: number
  /** Merged by someone other than the author. */
  acceptedCount: number
  selfMergedCount: number
  closedCount: number
  staleOpenCount: number
  /** PRs merged by someone else, closed, or stale. */
  verdictCount: number
  /** Share of verdicts that were merges, with a stale PR counted as half a rejection. */
  mergeRate: number
  trivialCount: number
  docsOnlyCount: number
  /** PRs that are tiny, only touch docs, or both. */
  tinyOrDocsCount: number
  emptyDescriptionCount: number
  defaultTitleCount: number
  linkedIssueCount: number
  aiMarkerCount: number
  /** PRs that credit an AI tool, or whose description claims changes the files don't show. */
  aiBoilerplateCount: number
  unsupportedClaimsCount: number
  maintainerFlaggedCount: number
  practiceRepoCount: number
  unresolvedChangesRequestedCount: number
  spamBurst: Burst | null
}

/** Profile counts. Pass PRs that are not drafts. */
export function summarizeProfile(signals: PullRequestSignals[]): ProfileStats {
  const count = (test: (s: PullRequestSignals) => boolean) => signals.filter(test).length
  let accepted = 0
  let verdictWeight = 0
  for (const { verdict } of signals) {
    if (verdict) {
      accepted += verdict.accepted
      verdictWeight += verdict.weight
    }
  }
  return {
    prCount: signals.length,
    mergedCount: count((s) => s.state === 'MERGED'),
    acceptedCount: count((s) => s.verdict?.accepted === 1),
    selfMergedCount: count((s) => s.selfMerged),
    closedCount: count((s) => s.state === 'CLOSED'),
    staleOpenCount: count((s) => s.stale),
    verdictCount: count((s) => s.verdict !== null),
    mergeRate: verdictWeight > 0 ? accepted / verdictWeight : 0,
    trivialCount: count((s) => s.trivial),
    docsOnlyCount: count((s) => s.docsOnly),
    tinyOrDocsCount: count((s) => s.trivial || s.docsOnly),
    emptyDescriptionCount: count((s) => s.emptyDescription),
    defaultTitleCount: count((s) => s.defaultTitle),
    linkedIssueCount: count((s) => s.linkedIssue),
    aiMarkerCount: count((s) => s.aiMarker),
    aiBoilerplateCount: count((s) => s.aiMarker || s.unsupportedClaims),
    unsupportedClaimsCount: count((s) => s.unsupportedClaims),
    maintainerFlaggedCount: count((s) => s.maintainerFlagged),
    practiceRepoCount: count((s) => s.practiceRepo),
    unresolvedChangesRequestedCount: count((s) => s.unresolvedChangesRequested),
    spamBurst: findSpamBurst(signals),
  }
}
