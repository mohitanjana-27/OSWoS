import { createHash } from 'node:crypto'
import { INSIDER_ROLES } from './contributions.js'
import type { JevClient, JevQuestion } from './jev-client.js'
import {
  CHANGE_KINDS,
  EXPLAINS_CHANGE_MAX,
  MAINTAINER_RESPONSES,
  type PrJudgment,
} from './scorer-judgment.js'
import { cleanDescription, isTestFile, linksIssue, type ScorableFile } from './scorer-signals.js'

export const QUESTION_SET = 1

export function judgeVersion(model: string): string {
  return `${model}/q${QUESTION_SET}`
}

export interface JudgeableComment {
  author: { login: string; __typename?: string } | null
  authorAssociation?: string | null
  body: string | null
  createdAt?: string | null
}

export interface JudgeableReview extends JudgeableComment {
  state: string
  submittedAt: string | null
  comments?: JudgeableComment[] | null
}

export interface JudgeablePullRequest {
  githubId: string
  repository: string
  repositoryDescription?: string | null
  title: string
  description: string | null
  changedFiles?: number | null
  closingIssueCount?: number | null
  authorLogin?: string | null
  files?: ScorableFile[] | null
  reviews: JudgeableReview[]
  comments?: JudgeableComment[] | null
}

export interface JudgeState {
  pull_request: {
    title: string
    description: string
    repository: { name: string; description: string | null }
    files_changed: number
    files: string[]
    test_files_changed: boolean
    linked_issue: boolean
  }
  maintainer_messages?: string[]
}

const MAX_DESCRIPTION = 3000
const MAX_FILES_LISTED = 50
const MAX_MESSAGE = 500
const MAX_MESSAGES = 12
const MAX_MESSAGES_TOTAL = 3000

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function isBot(author: JudgeableComment['author']): boolean {
  return author?.__typename === 'Bot' || /\[bot\]$/i.test(author?.login ?? '')
}

function maintainerMessages(pr: JudgeablePullRequest, author: string | null): string[] {
  const messages: { at: number; text: string }[] = []
  const add = (comment: JudgeableComment, decisive: boolean, at?: string | null) => {
    const login = comment.author?.login?.toLowerCase() ?? null
    const text = comment.body?.trim() ?? ''
    if (!text || isBot(comment.author) || (author !== null && login === author)) return
    if (!decisive && !INSIDER_ROLES.has(comment.authorAssociation ?? '')) return
    const time = Date.parse(at ?? '')
    messages.push({
      at: Number.isNaN(time) ? 0 : time,
      text: truncate(text.replace(/\s+/g, ' '), MAX_MESSAGE),
    })
  }
  for (const review of pr.reviews) {
    const decisive = review.state === 'APPROVED' || review.state === 'CHANGES_REQUESTED'
    add(review, decisive, review.submittedAt)
    for (const comment of review.comments ?? [])
      add(comment, decisive, comment.createdAt ?? review.submittedAt)
  }
  for (const comment of pr.comments ?? []) add(comment, false, comment.createdAt)

  const kept = messages.sort((a, b) => a.at - b.at).slice(-MAX_MESSAGES)
  let total = kept.reduce((sum, { text }) => sum + text.length, 0)
  while (total > MAX_MESSAGES_TOTAL && kept.length > 1) total -= kept.shift()?.text.length ?? 0
  return kept.map(({ text }) => text)
}

export function buildJudgeState(pr: JudgeablePullRequest, username?: string | null): JudgeState {
  const author = (pr.authorLogin ?? username ?? null)?.toLowerCase() ?? null
  const { text } = cleanDescription(pr.description)
  const files = pr.files ?? []
  const state: JudgeState = {
    pull_request: {
      title: pr.title,

      description: truncate(text, MAX_DESCRIPTION),
      repository: { name: pr.repository, description: pr.repositoryDescription ?? null },
      files_changed: Math.max(pr.changedFiles ?? 0, files.length),
      files: files
        .slice(0, MAX_FILES_LISTED)
        .map(({ path, additions, deletions }) => `${path} (+${additions} -${deletions})`),
      test_files_changed: files.some(({ path }) => isTestFile(path)),
      linked_issue: linksIssue(text, pr.closingIssueCount),
    },
  }
  const messages = maintainerMessages(pr, author)
  if (messages.length > 0) state.maintainer_messages = messages
  return state
}

const CHANGE_KIND_CRITERIA: Record<(typeof CHANGE_KINDS)[number], object> = {
  typo_or_wording: {
    what: 'Fixes spelling, grammar or wording in text, docs or code comments',
    examples: ['Fix typo in README', 'Reword an error message'],
  },
  formatting: { what: 'Whitespace, formatting or lint-only changes that change no behavior' },
  dependency_bump: { what: 'Updates dependency versions or lockfiles, and nothing else' },
  merge_noise: {
    what: 'Merges or syncs branches without a change of its own',
    examples: ["Merge branch 'main' into feature"],
  },
  docs_content: {
    what: 'Adds or rewrites documentation, guides or examples',
    not_for: 'Spelling or wording fixes',
  },
  tests: { what: 'Adds or changes tests only' },
  config_or_ci: { what: 'Changes build, CI, tooling or configuration' },
  bug_fix: { what: 'Fixes incorrect behavior in code' },
  feature: { what: 'Adds new behavior or a new capability in code' },
  refactor: { what: 'Restructures code without changing what it does' },
}

const MAINTAINER_RESPONSE_CRITERIA: Record<(typeof MAINTAINER_RESPONSES)[number], object> = {
  welcomed: { what: 'Thanked the author, approved or praised the change' },
  asked_for_changes: { what: 'Asked for changes or more information in a constructive way' },
  declined_as_unwanted: { what: 'Declined it as out of scope, a duplicate or not needed' },
  called_spam_or_low_effort: {
    what: 'Called it spam or low-effort, or said it was opened just to get a contribution counted',
    examples: ['Hacktoberfest spam', 'Please stop opening PRs like this'],
  },
  called_ai_generated: {
    what: 'Said it looks AI-generated, or that the author did not understand their own change',
  },
  nothing_substantive: { what: 'Only routine notes, such as CI results, merge notices or a bare thank-you' },
}

const QUESTIONS: Record<string, JevQuestion> = {
  change_kind: {
    type: 'choice',
    instructions: {
      question: 'What kind of change is `pull_request`?',
      focus: 'Judge the main purpose of the change from its title, description and file list.',
    },
    criteria: CHANGE_KIND_CRITERIA,
  },
  change_kind_fits: {
    type: 'noul',
    instructions:
      'Is `pull_request` mainly one of these: a typo or wording fix, formatting, a dependency bump, a branch ' +
      'merge, documentation, tests, configuration or CI, a bug fix, a feature, or a refactor?',
  },
  explains_change: {
    type: 'score',
    instructions: {
      question: 'How well does `pull_request.description` explain the change to a reviewer?',
      focus:
        'Judge only what the text tells a reviewer. Length, grammar, language and tone do not matter. ' +
        'When `pull_request.linked_issue` is true, a short pointer to the issue can be enough.',
    },
    criteria: [
      { what: 'Says nothing about the change', examples: ['(empty)', 'Please review', 'Fixed it'] },
      { what: 'Only repeats the title or lists the files' },
      { what: 'Says what changed' },
      { what: 'Says what changed and why, or how it was tested' },
    ],
  },
  template_only: {
    type: 'noul',
    instructions:
      'Is `pull_request.description` only placeholder text from a pull request template, with nothing the ' +
      'author wrote about this change?',
    criteria: {
      true: {
        what: 'Only template prompts or empty fields',
        examples: ['Describe your changes', 'Fixes # (issue)'],
      },
      false: { what: 'At least one sentence or note the author wrote about this change, or no text at all' },
    },
  },
  unsupported_claims: {
    type: 'noul',
    instructions: {
      question: 'Does `pull_request.description` claim changes that `pull_request.files` does not show?',
      focus:
        'Compare specific claims, such as added tests, docs or changes to a named area, with the file list. ' +
        '`pull_request.test_files_changed` says whether any test file changed.',
      note:
        'When `pull_request.files_changed` is larger than the number of listed files, answer no unless a ' +
        'claim clearly contradicts the listed files.',
    },
    criteria: {
      true: {
        what: 'Claims work that no listed file covers',
        examples: ['"Adds unit tests" when no test file changed'],
      },
      false: { what: 'The claims match the files, or the description makes no specific claims' },
    },
  },
  practice_repo: {
    type: 'noul',
    instructions:
      'Is `pull_request.repository` a practice repository where anyone opens pull requests to learn GitHub, ' +
      'rather than a software project?',
    criteria: {
      true: {
        what: 'Exists for practice contributions',
        examples: ['first-contributions', 'Add your name to a list', 'Hacktoberfest practice repos'],
      },
      false: { what: 'A real software project, library, tool, dataset or documentation site' },
    },
  },
}

const MAINTAINER_RESPONSE_QUESTION: JevQuestion = {
  type: 'choice',
  instructions: {
    question: 'How did the maintainers respond to this pull request in `maintainer_messages`?',
    focus: 'Judge what the maintainers said, not the pull request itself.',
  },
  criteria: MAINTAINER_RESPONSE_CRITERIA,
}

export function judgeQuestions(state: JudgeState): Record<string, JevQuestion> {
  return state.maintainer_messages
    ? { ...QUESTIONS, maintainer_response: MAINTAINER_RESPONSE_QUESTION }
    : { ...QUESTIONS }
}

function probability(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null
}

function noulAnswer(answer: unknown): number | undefined {
  const value = (answer as { type?: unknown; noul?: unknown } | null)?.noul
  return (answer as { type?: unknown } | null)?.type === 'noul'
    ? (probability(value) ?? undefined)
    : undefined
}

function choiceAnswer<T extends string>(
  answer: unknown,
  labels: readonly T[],
): Partial<Record<T, number>> | undefined {
  const typed = answer as { type?: unknown; probabilities?: Record<string, unknown> } | null
  if (typed?.type !== 'choice' || !typed.probabilities || typeof typed.probabilities !== 'object')
    return undefined
  const probabilities: Partial<Record<T, number>> = {}
  for (const label of labels) {
    const p = probability(typed.probabilities[label])
    if (p !== null) probabilities[label] = p
  }
  return Object.keys(probabilities).length > 0 ? probabilities : undefined
}

export function parseAnswers(answers: Record<string, unknown>): PrJudgment {
  const judgment: PrJudgment = {}

  const kinds = choiceAnswer(answers.change_kind, CHANGE_KINDS)
  if (kinds)
    judgment.changeKind = { probabilities: kinds, anyFits: noulAnswer(answers.change_kind_fits) ?? null }

  const explains = answers.explains_change as { type?: unknown; score?: unknown; confidence?: unknown } | null
  const confidence = probability(explains?.confidence)
  if (
    explains?.type === 'score' &&
    typeof explains.score === 'number' &&
    explains.score >= 0 &&
    explains.score <= EXPLAINS_CHANGE_MAX &&
    confidence !== null
  ) {
    judgment.explainsChange = { score: explains.score, confidence }
  }

  const templateOnly = noulAnswer(answers.template_only)
  if (templateOnly !== undefined) judgment.templateOnly = templateOnly
  const unsupportedClaims = noulAnswer(answers.unsupported_claims)
  if (unsupportedClaims !== undefined) judgment.unsupportedClaims = unsupportedClaims
  const practiceRepo = noulAnswer(answers.practice_repo)
  if (practiceRepo !== undefined) judgment.practiceRepo = practiceRepo

  const responses = choiceAnswer(answers.maintainer_response, MAINTAINER_RESPONSES)
  if (responses) judgment.maintainerResponse = { probabilities: responses }

  return judgment
}

export interface StoredJudgment {
  githubId: string
  questionSet: number
  model: string

  stateHash: string
  answers: PrJudgment
  inputTokens: number
}

export interface JudgeOptions {
  client: JevClient

  model: string
  username?: string | null

  cached: ReadonlyMap<string, StoredJudgment>

  tokenBudget: number
  signal?: AbortSignal

  deadlineMs?: number
  concurrency?: number
}

export interface JudgeRun {
  judgments: Map<string, StoredJudgment>

  fresh: StoredJudgment[]
  failed: number

  skipped: number
}

const DEFAULT_DEADLINE_MS = 20_000
const DEFAULT_CONCURRENCY = 5

const CHARS_PER_TOKEN = 3

export function hashState(state: JudgeState): string {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex')
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export async function judgePullRequests(
  pullRequests: readonly JudgeablePullRequest[],
  {
    client,
    model,
    username,
    cached,
    tokenBudget,
    signal,
    deadlineMs = DEFAULT_DEADLINE_MS,
    concurrency = DEFAULT_CONCURRENCY,
  }: JudgeOptions,
): Promise<JudgeRun> {
  const judgments = new Map<string, StoredJudgment>()
  const queue: {
    githubId: string
    state: JudgeState
    questions: Record<string, JevQuestion>
    hash: string
  }[] = []
  for (const pr of pullRequests) {
    const state = buildJudgeState(pr, username)
    const hash = hashState(state)
    const stored = cached.get(pr.githubId)
    if (stored) judgments.set(pr.githubId, stored)
    const current =
      stored && stored.stateHash === hash && stored.questionSet === QUESTION_SET && stored.model === model
    if (!current) queue.push({ githubId: pr.githubId, state, questions: judgeQuestions(state), hash })
  }

  const fresh: StoredJudgment[] = []
  let failed = 0
  let skipped = 0
  let budget = tokenBudget
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(new DOMException('Timed out', 'TimeoutError')), deadlineMs)
  const stop = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal

  async function work() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const estimate = Math.ceil(
        JSON.stringify({ state: item.state, questions: item.questions }).length / CHARS_PER_TOKEN,
      )
      if (stop.aborted || estimate > budget) {
        skipped += 1
        continue
      }
      budget -= estimate
      try {
        const response = await untilAborted(client.ask(item.state, item.questions, stop), stop)
        budget += estimate - response.inputTokens
        const judgment: StoredJudgment = {
          githubId: item.githubId,
          questionSet: QUESTION_SET,
          model,
          stateHash: item.hash,
          answers: parseAnswers(response.answers),
          inputTokens: response.inputTokens,
        }
        fresh.push(judgment)
        judgments.set(item.githubId, judgment)
      } catch {
        budget += estimate
        failed += 1
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, work))
    return { judgments, fresh, failed, skipped }
  } finally {
    clearTimeout(timer)
  }
}

export function usableJudgments(judgments: ReadonlyMap<string, StoredJudgment>): Map<string, PrJudgment> {
  const usable = new Map<string, PrJudgment>()
  for (const [githubId, judgment] of judgments) {
    if (judgment.questionSet === QUESTION_SET) usable.set(githubId, judgment.answers)
  }
  return usable
}
