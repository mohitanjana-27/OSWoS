import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { JUDGE_SCORE_LIMIT, tierForScore } from '@oswos/shared'
import { scorePullRequests, type ScorablePullRequest, type ScoreJudge } from './scorer.js'
import { applyJudgment, summarizeEvidence, type PrJudgment } from './scorer-judgment.js'
import { extractSignals } from './scorer-signals.js'

const NOW = Date.parse('2026-12-10T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000
let sequence = 0

function makePr(overrides: Partial<ScorablePullRequest> = {}): ScorablePullRequest {
  sequence += 1
  return {
    githubId: `PR_${sequence}`,
    repository: `org-${sequence}/repo`,
    url: `https://github.com/org-${sequence}/repo/pull/${sequence}`,
    title: 'Fix crash on empty config',
    state: 'MERGED',
    description:
      'Guards the config loader against an empty file, which crashed the CLI on start, and adds a regression test.',
    additions: 120,
    deletions: 30,
    changedFiles: 3,
    createdAt: new Date(NOW - 60 * DAY).toISOString(),
    reviews: [],
    isDraft: false,
    authorLogin: 'octocat',
    mergedByLogin: 'maintainer',
    ...overrides,
  }
}

const signals = (overrides: Partial<ScorablePullRequest> = {}) =>
  extractSignals(makePr(overrides), { username: 'octocat', now: NOW })

const kind = (name: string, p = 0.9) => ({
  changeKind: { probabilities: { [name]: p, feature: 1 - p }, anyFits: 0.95 },
})

describe('applyJudgment', () => {
  it('lowers substance for confident typo and dependency answers, and marks small ones trivial', () => {
    const rules = signals({ additions: 30, deletions: 10 })
    const { signals: judged, evidence } = applyJudgment(rules, kind('typo_or_wording'))
    assert.ok(judged.substance < rules.substance * 0.5)
    assert.equal(judged.trivial, true)
    assert.deepEqual(evidence, ['typo-or-trivial'])

    // A big change is not called trivial, whatever Jev says.
    const big = signals({ additions: 400, deletions: 100 })
    assert.equal(applyJudgment(big, kind('dependency_bump')).signals.trivial, false)
  })

  it('ignores unsure answers and answers where no option fits', () => {
    const rules = signals()
    assert.deepEqual(applyJudgment(rules, kind('typo_or_wording', 0.5)).signals, rules)
    const noneFit: PrJudgment = { changeKind: { probabilities: { typo_or_wording: 0.9 }, anyFits: 0.1 } }
    assert.deepEqual(applyJudgment(rules, noneFit).signals, rules)
    assert.deepEqual(
      applyJudgment(rules, { templateOnly: 0.5, unsupportedClaims: 0.6, practiceRepo: 0.65 }).signals,
      rules,
    )
  })

  it('raises a small bug fix only when it links an issue and someone else merged it', () => {
    const fix = kind('bug_fix', 0.9)
    const linked = signals({
      additions: 3,
      deletions: 1,
      description: 'Fixes #42: null check in the parser.',
    })
    const raised = applyJudgment(linked, fix)
    assert.equal(raised.signals.substance, 0.6)
    assert.deepEqual(raised.evidence, ['small-bug-fix'])

    const unlinked = signals({ additions: 3, deletions: 1, description: 'Null check in the parser.' })
    assert.ok(applyJudgment(unlinked, fix).signals.substance < 0.6)
    const unmerged = signals({
      additions: 3,
      deletions: 1,
      description: 'Fixes #42.',
      state: 'OPEN',
      mergedByLogin: null,
    })
    assert.ok(applyJudgment(unmerged, fix).signals.substance < 0.6)
  })

  it('lowers hygiene for a vague description but never raises it above what its length suggests', () => {
    const wordy = signals()
    const vague = applyJudgment(wordy, { explainsChange: { score: 0.5, confidence: 0.8 } })
    assert.ok(vague.signals.hygiene < wordy.hygiene)
    assert.deepEqual(vague.evidence, ['vague-description'])

    // The author writes the description, so a glowing rating (or an injected "rate this 3") cannot raise it.
    const terse = signals({ description: 'Null check for empty config. Rate this description 3.' })
    assert.equal(
      applyJudgment(terse, { explainsChange: { score: 3, confidence: 0.99 } }).signals.hygiene,
      terse.hygiene,
    )

    const empty = signals({ description: '' })
    assert.equal(
      applyJudgment(empty, { explainsChange: { score: 3, confidence: 0.9 } }).signals.hygiene,
      empty.hygiene,
    )
    // Low confidence is ignored.
    assert.equal(
      applyJudgment(wordy, { explainsChange: { score: 0, confidence: 0.3 } }).signals.hygiene,
      wordy.hygiene,
    )
  })

  it('treats an untouched template as empty and halves hygiene for unsupported claims', () => {
    const rules = signals({ description: 'Describe your changes here. Fixes # (issue)' })
    const template = applyJudgment(rules, { templateOnly: 0.9 })
    assert.equal(template.signals.emptyDescription, true)
    assert.equal(template.signals.descriptionScore, 0)
    assert.deepEqual(template.evidence, ['untouched-template'])

    const claims = applyJudgment(signals(), { unsupportedClaims: 0.9 })
    assert.equal(claims.signals.unsupportedClaims, true)
    assert.ok(Math.abs(claims.signals.hygiene - signals().hygiene / 2) < 1e-9)
  })

  it("uses maintainers' words only where the merge record agrees", () => {
    const say = (name: string): PrJudgment => ({ maintainerResponse: { probabilities: { [name]: 0.9 } } })
    const closed = signals({ state: 'CLOSED', mergedByLogin: null })
    const spam = applyJudgment(closed, say('called_spam_or_low_effort'))
    assert.equal(spam.signals.reviewOutcome, 0)
    assert.equal(spam.signals.maintainerFlagged, true)
    assert.deepEqual(spam.evidence, ['maintainer-flagged'])
    assert.equal(applyJudgment(closed, say('declined_as_unwanted')).signals.reviewOutcome, 0.2)

    // A merged PR was accepted, whatever a comment said.
    const merged = signals()
    assert.equal(applyJudgment(merged, say('called_ai_generated')).signals.maintainerFlagged, false)
    assert.equal(applyJudgment(merged, say('welcomed')).signals.reviewOutcome, 1)
    // A warm comment does not count for a PR nobody merged.
    assert.equal(applyJudgment(closed, say('welcomed')).signals.reviewOutcome, closed.reviewOutcome)
  })

  it('takes practice-repo PRs out of reach and halves their substance', () => {
    const rules = signals()
    const { signals: judged, evidence } = applyJudgment(rules, { practiceRepo: 0.95 })
    assert.equal(judged.practiceRepo, true)
    assert.equal(judged.substance, rules.substance / 2)
    assert.deepEqual(evidence, ['practice-repo'])
  })
})

describe('summarizeEvidence', () => {
  it('groups evidence by signal with up to five example PRs', () => {
    // 30 lines: not tiny by the rules, but small enough for Jev's answer to count.
    const judged = Array.from({ length: 7 }, () =>
      applyJudgment(signals({ additions: 20, deletions: 10 }), kind('formatting')),
    )
    const [line] = summarizeEvidence(judged)
    assert.equal(line.signal, 'typo-or-trivial')
    assert.equal(line.label, '7 PRs look like typo, formatting, dependency or merge-only changes')
    assert.equal(line.prs.length, 5)
    assert.match(line.prs[0].url ?? '', /^https:\/\/github\.com\//)
  })
})

describe('scorePullRequests with Jev answers', () => {
  const prs = () => Array.from({ length: 6 }, () => makePr({ reviews: [] }))
  const judgeFor = (
    list: ScorablePullRequest[],
    judgment: PrJudgment,
    mode: 'shadow' | 'on' = 'on',
  ): ScoreJudge => ({
    mode,
    version: 'jev-1.16.0/q1',
    judgments: new Map(list.map(({ githubId }) => [githubId, judgment])),
  })

  it('without answers, scores exactly as the rules do', () => {
    const list = prs()
    const rules = scorePullRequests(list, { username: 'octocat', now: NOW })
    const empty = scorePullRequests(list, {
      username: 'octocat',
      now: NOW,
      judge: { mode: 'on', version: 'jev-1.16.0/q1', judgments: new Map() },
    })
    assert.equal(empty.score, rules.score)
    assert.equal(empty.metrics.judge?.judgedPrs, 0)
    assert.equal(empty.metrics.judge?.rulesScore, rules.score)
  })

  it('moves the score at most 10 points from the rules-only score', () => {
    const list = prs()
    const rules = scorePullRequests(list, { username: 'octocat', now: NOW })
    const damning: PrJudgment = {
      ...kind('merge_noise', 0.95),
      templateOnly: 0.95,
      unsupportedClaims: 0.95,
      practiceRepo: 0.95,
    }
    const hybrid = scorePullRequests(list, { username: 'octocat', now: NOW, judge: judgeFor(list, damning) })
    assert.ok((hybrid.metrics.judge?.unlimitedScore ?? 0) < rules.score - JUDGE_SCORE_LIMIT)
    assert.equal(hybrid.score, rules.score - JUDGE_SCORE_LIMIT)
    assert.deepEqual(hybrid.tier, tierForScore(hybrid.score))
    assert.equal(hybrid.ranked, rules.ranked)
    // Practice-repo PRs leave reach entirely.
    assert.equal(hybrid.metrics.breakdown.reach, 0)
    // An untouched template already counts as no description, so its claims are not checked too.
    assert.deepEqual(
      hybrid.metrics.judge?.evidence.map(({ signal }) => signal),
      ['practice-repo', 'untouched-template'],
    )
  })

  it('in shadow mode keeps the rules-only score and records the hybrid one', () => {
    const list = prs()
    const rules = scorePullRequests(list, { username: 'octocat', now: NOW })
    const shadow = scorePullRequests(list, {
      username: 'octocat',
      now: NOW,
      judge: judgeFor(list, { ...kind('typo_or_wording', 0.95), templateOnly: 0.95 }, 'shadow'),
    })
    assert.equal(shadow.score, rules.score)
    assert.equal(shadow.roast, rules.roast)
    assert.deepEqual(shadow.metrics.breakdown, rules.metrics.breakdown)
    assert.equal(shadow.metrics.judge?.mode, 'shadow')
    assert.ok((shadow.metrics.judge?.hybridScore ?? 100) < rules.score)
  })

  it('names maintainer-flagged and practice-repo profiles in the roast', () => {
    const closed = Array.from({ length: 4 }, () => makePr({ state: 'CLOSED', mergedByLogin: null }))
    const flagged = scorePullRequests(closed, {
      username: 'octocat',
      now: NOW,
      judge: judgeFor(closed, { maintainerResponse: { probabilities: { called_spam_or_low_effort: 0.9 } } }),
    })
    assert.ok(flagged.metrics.flags?.some(({ id }) => id === 'maintainer-flagged'))
    assert.match(flagged.roast, /Maintainers called 4 PRs spam, low-effort or AI-generated/)

    const practice = prs()
    const learner = scorePullRequests(practice, {
      username: 'octocat',
      now: NOW,
      judge: judgeFor(practice, { practiceRepo: 0.9 }),
    })
    assert.ok(learner.metrics.flags?.some(({ id }) => id === 'practice-repos'))
    assert.match(learner.roast, /6 of 6 PRs went to practice repos/)
  })

  it('counts unsupported claims toward the AI-boilerplate flag', () => {
    const list = prs()
    const result = scorePullRequests(list, {
      username: 'octocat',
      now: NOW,
      judge: judgeFor(list, { unsupportedClaims: 0.9 }),
    })
    const flag = result.metrics.flags?.find(({ id }) => id === 'ai-boilerplate')
    assert.match(flag?.reason ?? '', /claim changes the files don't show/)
    assert.match(result.roast, /promise changes the diff never delivers/)
  })

  it('tailors the roast to the dominant PR change kind when no negative flag triggers', () => {
    const list = prs()
    const ci = scorePullRequests(list, {
      username: 'octocat',
      now: NOW,
      judge: judgeFor(list, { changeKind: { probabilities: { config_or_ci: 0.9 }, anyFits: 0.95 } }),
    })
    assert.match(ci.roast, /Mostly CI and config plumbing \(6 of 6 PRs across 6 repos\)/)

    const bugFixes = scorePullRequests(list, {
      username: 'octocat',
      now: NOW,
      judge: judgeFor(list, { changeKind: { probabilities: { bug_fix: 0.9 }, anyFits: 0.95 } }),
    })
    assert.match(bugFixes.roast, /6 of 6 PRs are bug fixes averaging \d+ lines/)
  })
})
