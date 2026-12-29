import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { createJevClient } from './jev-client.js'
import { loadJevSettings } from './jev-config.js'
import { buildJudgeState, judgeQuestions, parseAnswers, type JudgeablePullRequest } from './judge.js'
import { CHOICE_MIN, NOUL_NO, NOUL_YES, SCORE_MIN_CONFIDENCE, type PrJudgment } from './scorer-judgment.js'

/**
 * Measures Jev's answers against hand labels before they affect any score. Reads stored PRs, calls Jev and
 * prints accuracy per question. Writes nothing.
 *
 *   npm run jev:eval -- labels.json
 *
 * labels.json lists stored PRs by GitHub ID with the answers a person gave. Leave out questions you did not label:
 *   [{ "githubId": "PR_kwDO…", "labels": { "change_kind": "bug_fix", "explains_change": 2, "template_only": false,
 *      "unsupported_claims": false, "maintainer_response": "welcomed", "practice_repo": false } }]
 */

interface Labels {
  change_kind?: string
  explains_change?: number
  template_only?: boolean
  unsupported_claims?: boolean
  maintainer_response?: string
  practice_repo?: boolean
}

interface Tally {
  labelled: number
  answered: number
  correct: number
  /** Answers confident enough for the scorer to use. */
  confident: number
  confidentCorrect: number
  /** Squared error of yes/no probabilities. */
  brier: number
}

const QUESTIONS = [
  'change_kind',
  'explains_change',
  'template_only',
  'unsupported_claims',
  'maintainer_response',
  'practice_repo',
] as const
type QuestionName = (typeof QUESTIONS)[number]

function topChoice(probabilities: Record<string, number | undefined> | undefined) {
  let best: { name: string; p: number } | null = null
  for (const [name, p] of Object.entries(probabilities ?? {})) {
    if (p !== undefined && (best === null || p > best.p)) best = { name, p }
  }
  return best
}

/** Whether the answer matches the label, and whether it was confident. Undefined when there is no answer. */
function grade(question: QuestionName, judgment: PrJudgment, label: string | number | boolean) {
  switch (question) {
    case 'change_kind':
    case 'maintainer_response': {
      const answer = topChoice(
        question === 'change_kind'
          ? judgment.changeKind?.probabilities
          : judgment.maintainerResponse?.probabilities,
      )
      return answer && { correct: answer.name === label, confident: answer.p >= CHOICE_MIN }
    }
    case 'explains_change': {
      const answer = judgment.explainsChange
      return (
        answer && {
          correct: Math.round(answer.score) === label,
          confident: answer.confidence >= SCORE_MIN_CONFIDENCE,
        }
      )
    }
    default: {
      const p =
        question === 'template_only'
          ? judgment.templateOnly
          : question === 'unsupported_claims'
            ? judgment.unsupportedClaims
            : judgment.practiceRepo
      return (
        p !== undefined && {
          correct: p >= 0.5 === label,
          confident: p >= NOUL_YES || p <= NOUL_NO,
          brier: (p - (label ? 1 : 0)) ** 2,
        }
      )
    }
  }
}

const labelsPath = process.argv[2]
if (!labelsPath) throw new Error('Usage: npm run jev:eval -- labels.json')
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required')
const settings = loadJevSettings()
if (!settings.apiKey) throw new Error('PERPLEXITY_API_KEY is required')

const labelled = JSON.parse(await readFile(labelsPath, 'utf8')) as { githubId: string; labels: Labels }[]
const pool = new pg.Pool({ connectionString: databaseUrl })
const client = createJevClient({ apiKey: settings.apiKey, model: settings.model, baseUrl: settings.baseUrl })
const tallies = Object.fromEntries(
  QUESTIONS.map((q) => [
    q,
    { labelled: 0, answered: 0, correct: 0, confident: 0, confidentCorrect: 0, brier: 0 },
  ]),
) as Record<QuestionName, Tally>
let tokens = 0
let missing = 0

try {
  for (const { githubId, labels } of labelled) {
    const { rows } = await pool.query<JudgeablePullRequest & { username: string | null }>(
      `SELECT pr.github_id AS "githubId", pr.repository, pr.repository_description AS "repositoryDescription",
         pr.title, pr.description, pr.changed_files AS "changedFiles", pr.closing_issue_count AS "closingIssueCount",
         pr.author_login AS "authorLogin", pr.files, pr.reviews, pr.comments, p.github_username AS username
       FROM pull_requests pr JOIN profiles p ON p.id = pr.user_id
       WHERE pr.github_id = $1 LIMIT 1`,
      [githubId],
    )
    if (!rows[0]) {
      missing += 1
      continue
    }
    const state = buildJudgeState(rows[0], rows[0].username)
    const response = await client.ask(state, judgeQuestions(state))
    tokens += response.inputTokens
    const judgment = parseAnswers(response.answers)
    for (const question of QUESTIONS) {
      const label = labels[question]
      if (label === undefined) continue
      const tally = tallies[question]
      tally.labelled += 1
      const result = grade(question, judgment, label)
      if (!result) continue
      tally.answered += 1
      if (result.correct) tally.correct += 1
      if (result.confident) {
        tally.confident += 1
        if (result.correct) tally.confidentCorrect += 1
      }
      if ('brier' in result && result.brier !== undefined) tally.brier += result.brier
    }
  }
} finally {
  await pool.end()
}

const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '-')
console.log(
  `Model ${settings.model}. ${labelled.length - missing} PRs judged, ${missing} not found, ${tokens} input tokens.`,
)
console.table(
  Object.fromEntries(
    QUESTIONS.map((q) => {
      const t = tallies[q]
      return [
        q,
        {
          labelled: t.labelled,
          answered: t.answered,
          accuracy: pct(t.correct, t.answered),
          'confident share': pct(t.confident, t.answered),
          'confident accuracy': pct(t.confidentCorrect, t.confident),
          brier:
            q.endsWith('_only') || q.endsWith('_claims') || q === 'practice_repo'
              ? t.answered > 0
                ? (t.brier / t.answered).toFixed(3)
                : '-'
              : '',
        },
      ]
    }),
  ),
)
console.log(
  'The scorer only uses confident answers, so "confident accuracy" is the number to compare with the rules.',
)
