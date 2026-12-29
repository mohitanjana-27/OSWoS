import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { JevClient, JevQuestion } from './jev-client.js'
import {
  buildJudgeState,
  hashState,
  judgePullRequests,
  judgeQuestions,
  parseAnswers,
  QUESTION_SET,
  usableJudgments,
  type JudgeablePullRequest,
  type StoredJudgment,
} from './judge.js'

function makePr(overrides: Partial<JudgeablePullRequest> = {}): JudgeablePullRequest {
  return {
    githubId: 'PR_1',
    repository: 'org/tool',
    repositoryDescription: 'A command-line tool',
    title: 'Fix crash on empty config',
    description:
      '<!-- Describe your change -->\n## Summary\nGuards against an empty config file.\n- [x] Tests added',
    changedFiles: 2,
    closingIssueCount: 0,
    authorLogin: 'octocat',
    files: [
      { path: 'src/config.ts', additions: 4, deletions: 1 },
      { path: 'src/config.test.ts', additions: 12, deletions: 0 },
    ],
    reviews: [],
    comments: [],
    ...overrides,
  }
}

const comment = (
  login: string,
  body: string,
  role = 'MEMBER',
  type = 'User',
  at = '2026-12-01T10:00:00Z',
) => ({
  author: { login, __typename: type },
  authorAssociation: role,
  body,
  createdAt: at,
})

const answers = {
  change_kind: {
    type: 'choice',
    choice: 'bug_fix',
    confidence: 0.8,
    probabilities: { bug_fix: 0.9, feature: 0.05, refactor: 0.05 },
  },
  change_kind_fits: { type: 'noul', noul: 0.95 },
  explains_change: {
    type: 'score',
    score: 2.1,
    confidence: 0.7,
    probabilities: { '0': 0, '1': 0.1, '2': 0.7, '3': 0.2 },
  },
  template_only: { type: 'noul', noul: 0.02 },
  unsupported_claims: { type: 'noul', noul: 0.1 },
  practice_repo: { type: 'noul', noul: 0.01 },
}

function fakeClient(
  respond: (state: unknown, questions: Record<string, JevQuestion>) => Promise<unknown> | unknown,
  inputTokens = 1000,
) {
  const calls: { state: unknown; questions: Record<string, JevQuestion> }[] = []
  const client: JevClient = {
    async ask(state, questions) {
      calls.push({ state, questions })
      const result = await respond(state, questions)
      return { model: 'jev-1.16.0', answers: result as Record<string, unknown>, inputTokens }
    },
  }
  return { client, calls }
}

describe('buildJudgeState', () => {
  it('sends the cleaned description, the file list and code-checked facts', () => {
    const state = buildJudgeState(makePr({ description: 'Fixes #12.\n<!-- template -->' }))
    assert.deepEqual(state, {
      pull_request: {
        title: 'Fix crash on empty config',
        description: 'Fixes #12.',
        repository: { name: 'org/tool', description: 'A command-line tool' },
        files_changed: 2,
        files: ['src/config.ts (+4 -1)', 'src/config.test.ts (+12 -0)'],
        test_files_changed: true,
        linked_issue: true,
      },
    })
  })

  it('caps the file list and long descriptions', () => {
    const files = Array.from({ length: 80 }, (_, i) => ({ path: `src/f${i}.ts`, additions: 1, deletions: 0 }))
    const state = buildJudgeState(makePr({ files, changedFiles: 150, description: 'x'.repeat(5000) }))
    assert.equal(state.pull_request.files.length, 50)
    assert.equal(state.pull_request.files_changed, 150)
    assert.equal(state.pull_request.description.length, 3000)
    assert.equal(state.pull_request.test_files_changed, false)
  })

  it("keeps only maintainers' messages: no bots, no author, no drive-by commenters", () => {
    const state = buildJudgeState(
      makePr({
        comments: [
          comment('maintainer', 'Thanks, this is great!', 'MEMBER', 'User', '2026-12-02T00:00:00Z'),
          comment('octocat', 'Please merge', 'CONTRIBUTOR'),
          comment('ci-helper', 'Coverage 99%', 'NONE', 'Bot'),
          comment('codecov[bot]', 'Coverage report', 'NONE'),
          comment('passerby', '+1', 'NONE'),
        ],
        reviews: [
          // A reviewer who approves speaks for the project, whatever their listed role.
          {
            ...comment('reviewer', 'Looks good, one nit', 'CONTRIBUTOR', 'User'),
            state: 'APPROVED',
            submittedAt: '2026-12-01T00:00:00Z',
            comments: [
              comment('reviewer', 'Rename this variable', 'CONTRIBUTOR', 'User', '2026-12-01T00:00:00Z'),
            ],
          },
          {
            ...comment('passerby', 'Interesting', 'NONE'),
            state: 'COMMENTED',
            submittedAt: '2026-12-03T00:00:00Z',
          },
        ],
      }),
    )
    assert.deepEqual(state.maintainer_messages, [
      'Looks good, one nit',
      'Rename this variable',
      'Thanks, this is great!',
    ])
  })

  it('asks the maintainer question only when maintainers wrote something', () => {
    const quiet = buildJudgeState(makePr())
    assert.equal('maintainer_messages' in quiet, false)
    assert.equal('maintainer_response' in judgeQuestions(quiet), false)

    const discussed = buildJudgeState(makePr({ comments: [comment('maintainer', 'Thanks!')] }))
    assert.equal(judgeQuestions(discussed).maintainer_response.type, 'choice')
  })
})

describe('judgeQuestions', () => {
  it('defines valid Choice, Score and Noul questions', () => {
    const questions = judgeQuestions(
      buildJudgeState(makePr({ comments: [comment('maintainer', 'Thanks!')] })),
    )
    assert.deepEqual(Object.keys(questions).sort(), [
      'change_kind',
      'change_kind_fits',
      'explains_change',
      'maintainer_response',
      'practice_repo',
      'template_only',
      'unsupported_claims',
    ])
    for (const question of Object.values(questions)) {
      if (question.type === 'choice') {
        const options = Object.keys(question.criteria as object).length
        assert.ok(options >= 2 && options <= 255)
      }
      if (question.type === 'score') {
        const levels = (question.criteria as unknown[]).length
        assert.ok(levels >= 1 && levels <= 10)
      }
    }
  })
})

describe('parseAnswers', () => {
  it('reads valid answers', () => {
    assert.deepEqual(parseAnswers(answers), {
      changeKind: { probabilities: { bug_fix: 0.9, feature: 0.05, refactor: 0.05 }, anyFits: 0.95 },
      explainsChange: { score: 2.1, confidence: 0.7 },
      templateOnly: 0.02,
      unsupportedClaims: 0.1,
      practiceRepo: 0.01,
    })
  })

  it('drops malformed answers and unknown options instead of failing', () => {
    assert.deepEqual(
      parseAnswers({
        change_kind: { type: 'choice', probabilities: { bogus: 1, feature: 'high' } },
        explains_change: { type: 'score', score: 7, confidence: 0.9 },
        template_only: { type: 'choice', noul: 0.9 },
        unsupported_claims: { type: 'noul', noul: 1.5 },
        practice_repo: null,
        maintainer_response: { type: 'choice', probabilities: { welcomed: 0.7, ignored: 0.3 } },
      }),
      { maintainerResponse: { probabilities: { welcomed: 0.7 } } },
    )
  })
})

describe('judgePullRequests', () => {
  const options = (
    client: JevClient,
    cached = new Map<string, StoredJudgment>(),
    tokenBudget = 1_000_000,
  ) => ({
    client,
    model: 'jev-1.16.0',
    username: 'octocat',
    cached,
    tokenBudget,
  })

  it('asks once per PR and returns parsed answers to store', async () => {
    const { client, calls } = fakeClient(() => answers)
    const prs = [makePr(), makePr({ githubId: 'PR_2', title: 'Add retries' })]
    const run = await judgePullRequests(prs, options(client))
    assert.equal(calls.length, 2)
    assert.deepEqual(
      run.fresh.map(({ githubId, questionSet, model, inputTokens }) => ({
        githubId,
        questionSet,
        model,
        inputTokens,
      })),
      [
        { githubId: 'PR_1', questionSet: QUESTION_SET, model: 'jev-1.16.0', inputTokens: 1000 },
        { githubId: 'PR_2', questionSet: QUESTION_SET, model: 'jev-1.16.0', inputTokens: 1000 },
      ],
    )
    assert.equal(run.fresh[0].stateHash, hashState(buildJudgeState(prs[0], 'octocat')))
    assert.equal(run.judgments.size, 2)
  })

  it('reuses stored answers for unchanged PRs and asks again when a PR changed', async () => {
    const pr = makePr()
    const stored: StoredJudgment = {
      githubId: 'PR_1',
      questionSet: QUESTION_SET,
      model: 'jev-1.16.0',
      stateHash: hashState(buildJudgeState(pr, 'octocat')),
      answers: { templateOnly: 0.9 },
      inputTokens: 900,
    }
    const { client, calls } = fakeClient(() => answers)
    const reused = await judgePullRequests([pr], options(client, new Map([['PR_1', stored]])))
    assert.equal(calls.length, 0)
    assert.deepEqual(reused.judgments.get('PR_1'), stored)

    const changed = await judgePullRequests(
      [makePr({ title: 'Fix crash on empty or missing config' })],
      options(client, new Map([['PR_1', stored]])),
    )
    assert.equal(calls.length, 1)
    assert.equal(changed.fresh.length, 1)

    // A different model or question set is asked again too.
    await judgePullRequests([pr], options(client, new Map([['PR_1', { ...stored, model: 'jev-1.14.0' }]])))
    assert.equal(calls.length, 2)
  })

  it('keeps going when one request fails, and keeps older answers for that PR', async () => {
    const older: StoredJudgment = {
      githubId: 'PR_bad',
      questionSet: QUESTION_SET,
      model: 'jev-1.16.0',
      stateHash: 'outdated',
      answers: { practiceRepo: 0.1 },
      inputTokens: 500,
    }
    const { client } = fakeClient((state) => {
      if ((state as { pull_request: { title: string } }).pull_request.title === 'bad')
        throw new Error('HTTP 500')
      return answers
    })
    const run = await judgePullRequests(
      [makePr({ githubId: 'PR_bad', title: 'bad' }), makePr({ githubId: 'PR_ok' })],
      options(client, new Map([['PR_bad', older]])),
    )
    assert.equal(run.failed, 1)
    assert.deepEqual(
      run.fresh.map(({ githubId }) => githubId),
      ['PR_ok'],
    )
    assert.deepEqual(run.judgments.get('PR_bad'), older)
  })

  it('stops asking once the token budget is spent', async () => {
    const prs = Array.from({ length: 4 }, (_, i) => makePr({ githubId: `PR_${i}` }))

    // The budget fits one request's estimate, but Jev reports far more tokens used, so nothing else is sent.
    const costly = fakeClient(() => answers, 1_000_000)
    const run = await judgePullRequests(prs, {
      ...options(costly.client, undefined, 100_000),
      concurrency: 1,
    })
    assert.equal(costly.calls.length, 1)
    assert.equal(run.skipped, 3)

    const empty = fakeClient(() => answers)
    const none = await judgePullRequests(prs, options(empty.client, undefined, 0))
    assert.equal(empty.calls.length, 0)
    assert.equal(none.skipped, 4)
  })

  it('runs at most five requests at a time and leaves the rest when the deadline passes', async () => {
    let active = 0
    let peak = 0
    const { client } = fakeClient(async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return answers
    })
    const prs = Array.from({ length: 12 }, (_, i) => makePr({ githubId: `PR_${i}` }))
    const run = await judgePullRequests(prs, options(client))
    assert.equal(run.fresh.length, 12)
    assert.equal(peak, 5)

    const slow = fakeClient(() => new Promise(() => {}))
    const late = await judgePullRequests(prs.slice(0, 3), { ...options(slow.client), deadlineMs: 20 })
    assert.equal(late.fresh.length, 0)
  })
})

describe('usableJudgments', () => {
  it('uses answers from the current question set only', () => {
    const judgment = (questionSet: number): StoredJudgment => ({
      githubId: `PR_${questionSet}`,
      questionSet,
      model: 'jev-1.16.0',
      stateHash: 'hash',
      answers: { templateOnly: 0.9 },
      inputTokens: 10,
    })
    const usable = usableJudgments(
      new Map([
        ['PR_now', { ...judgment(QUESTION_SET), githubId: 'PR_now' }],
        ['PR_old', { ...judgment(QUESTION_SET + 1), githubId: 'PR_old' }],
      ]),
    )
    assert.deepEqual([...usable.keys()], ['PR_now'])
  })
})
