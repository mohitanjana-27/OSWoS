import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  cleanDescription,
  descriptionFactor,
  extractSignals,
  isDefaultTitle,
  isDocsFile,
  findSpamBurst,
  isGeneratedFile,
  substanceFactor,
  type ScorablePullRequest,
} from './scorer-signals.js'

const NOW = Date.parse('2026-12-10T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000

function makePr(overrides: Partial<ScorablePullRequest> = {}): ScorablePullRequest {
  return {
    githubId: 'PR_1',
    repository: 'Org/Repo',
    title: 'Improve parser performance',
    state: 'MERGED',
    description: 'Refactors the tokenizer.',
    additions: 120,
    deletions: 45,
    changedFiles: 2,
    createdAt: new Date(NOW - 10 * DAY).toISOString(),
    reviews: [],
    authorLogin: 'octocat',
    mergedByLogin: 'maintainer',
    ...overrides,
  }
}

const signals = (overrides: Partial<ScorablePullRequest> = {}) =>
  extractSignals(makePr(overrides), { username: 'octocat', now: NOW })

function review(state: string, login: string | null = 'maintainer', minute = 0, type = 'User') {
  return {
    author: login === null ? null : { login, __typename: type },
    state,
    submittedAt: new Date(NOW - DAY + minute * 60_000).toISOString(),
  }
}

describe('cleanDescription', () => {
  it('drops template comments, headings, checkboxes and rules', () => {
    const template = [
      '<!-- Describe your change. -->',
      '## Description',
      '',
      '---',
      '- [ ] Tests added',
      '* [x] Docs updated',
      '1. [ ] Changelog entry',
    ].join('\n')
    assert.deepEqual(cleanDescription(template), { text: '', aiMarker: false })
    assert.equal(
      cleanDescription('## Summary\nAdds a retry.\n\n- Handles 503').text,
      'Adds a retry. - Handles 503',
    )
    assert.equal(cleanDescription(null).text, '')
  })

  it('flags and removes explicit AI credits only', () => {
    for (const credit of [
      '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
      'This description was written by ChatGPT.',
      'Co-authored-by: Copilot <copilot@users.noreply.github.com>',
    ]) {
      assert.deepEqual(cleanDescription(`Adds a retry.\n\n${credit}`), {
        text: 'Adds a retry.',
        aiMarker: true,
      })
    }
    assert.equal(cleanDescription('Certainly! This PR fixes the cache.').aiMarker, false)
    assert.equal(cleanDescription('Generated the fixtures with a script.').aiMarker, false)
  })
})

describe('isDefaultTitle', () => {
  it("recognizes GitHub's web-editor titles and one-word titles", () => {
    for (const title of [
      'Update README.md',
      'Create CONTRIBUTING.md',
      'Add files via upload',
      'Patch 1',
      'Update',
      'WIP',
    ]) {
      assert.equal(isDefaultTitle(title), true, title)
    }
    for (const title of [
      'Update dependencies',
      'Fix race in scheduler',
      'Update README.md with install steps',
    ]) {
      assert.equal(isDefaultTitle(title), false, title)
    }
  })
})

describe('file classification', () => {
  it('treats lockfiles, build output, vendored code and snapshots as generated', () => {
    for (const path of [
      'package-lock.json',
      'web/yarn.lock',
      'Cargo.lock',
      'go.sum',
      'dist/app.js',
      'src/__snapshots__/app.test.ts.snap',
      'vendor/github.com/pkg/errors/errors.go',
      'assets/app.min.js',
    ]) {
      assert.equal(isGeneratedFile(path), true, path)
    }
    for (const path of ['src/lock.ts', 'distance.py', 'build.gradle', 'src/index.ts']) {
      assert.equal(isGeneratedFile(path), false, path)
    }
  })

  it('recognizes docs by extension, folder and name', () => {
    for (const path of ['README.md', 'docs/setup.txt', 'LICENSE', 'CHANGELOG', 'site/guide.mdx']) {
      assert.equal(isDocsFile(path), true, path)
    }
    for (const path of ['src/readme.ts', 'requirements.txt', 'src/docsify.js']) {
      assert.equal(isDocsFile(path), false, path)
    }
  })
})

describe('curves', () => {
  it('rises with size, levels off, and dips for very large changes', () => {
    assert.equal(substanceFactor(0), 0)
    assert.ok(substanceFactor(5) < substanceFactor(30))
    assert.equal(substanceFactor(60), 1)
    assert.equal(substanceFactor(800), 1)
    assert.ok(substanceFactor(20_000) < substanceFactor(2000))
    assert.ok(substanceFactor(10) - substanceFactor(9) < 0.05)
  })

  it('gives more credit to longer descriptions without jumps', () => {
    assert.equal(descriptionFactor(0), 0)
    assert.equal(descriptionFactor(120), 1)
    assert.equal(descriptionFactor(5000), 1)
    assert.ok(descriptionFactor(101) - descriptionFactor(100) < 0.01)
  })
})

describe('extractSignals', () => {
  it('leaves generated files out of the line count', () => {
    const pr = signals({
      additions: 300,
      deletions: 0,
      files: [
        { path: 'package-lock.json', additions: 290, deletions: 0 },
        { path: 'src/index.ts', additions: 10, deletions: 0 },
      ],
    })
    assert.equal(pr.lines, 300)
    assert.equal(pr.effectiveLines, 10)
    assert.equal(pr.docsOnly, false)
  })

  it('calls a PR docs-only only when the whole file list is known', () => {
    const docs = { path: 'README.md', additions: 3, deletions: 1 }
    assert.equal(signals({ additions: 3, deletions: 1, changedFiles: 1, files: [docs] }).docsOnly, true)
    assert.equal(signals({ additions: 3, deletions: 1, changedFiles: 150, files: [docs] }).docsOnly, false)
    assert.equal(signals({ files: null }).docsOnly, false)
  })

  it('gives merged, closed, stale and pending PRs different verdicts', () => {
    assert.deepEqual(signals().verdict, { accepted: 1, weight: 1 })
    assert.deepEqual(signals({ state: 'CLOSED', mergedByLogin: null }).verdict, { accepted: 0, weight: 1 })

    const stale = signals({
      state: 'OPEN',
      mergedByLogin: null,
      createdAt: new Date(NOW - 31 * DAY).toISOString(),
    })
    assert.equal(stale.stale, true)
    assert.deepEqual(stale.verdict, { accepted: 0, weight: 0.5 })

    assert.equal(signals({ state: 'OPEN', mergedByLogin: null }).verdict, null)
    assert.equal(
      signals({ state: 'OPEN', isDraft: true, createdAt: new Date(NOW - 90 * DAY).toISOString() }).verdict,
      null,
    )
  })

  it('treats a merge by the author as no verdict', () => {
    const pr = signals({ mergedByLogin: 'OctoCat' })
    assert.equal(pr.selfMerged, true)
    assert.equal(pr.verdict, null)
  })

  it("keeps each reviewer's final decision and ignores dismissed and bot reviews", () => {
    const open = { state: 'OPEN', mergedByLogin: null } as const
    // A later comment does not undo an approval.
    assert.equal(
      signals({ ...open, reviews: [review('APPROVED', 'a', 1), review('COMMENTED', 'a', 2)] }).reviewOutcome,
      0.75,
    )
    // A later approval replaces a change request.
    assert.equal(
      signals({ ...open, reviews: [review('CHANGES_REQUESTED', 'a', 1), review('APPROVED', 'a', 2)] })
        .reviewOutcome,
      0.75,
    )
    assert.equal(signals({ ...open, reviews: [review('COMMENTED')] }).reviewOutcome, 0.5)
    assert.equal(signals({ ...open, reviews: [review('CHANGES_REQUESTED')] }).reviewOutcome, 0.2)
    assert.equal(signals({ reviews: [review('COMMENTED')] }).reviewOutcome, 0.85)
    assert.equal(signals({ reviews: [review('DISMISSED')] }).reviewOutcome, null)
    // A deleted account is still a person.
    assert.equal(signals({ reviews: [review('APPROVED', null)] }).reviewOutcome, 1)

    const bots = signals({
      reviews: [review('COMMENTED', 'coderabbitai', 0, 'Bot'), review('APPROVED', 'helper[bot]')],
    })
    assert.equal(bots.reviewOutcome, null)
    assert.equal(bots.botReviews, 2)
  })

  it('counts a change request as unresolved only once the PR is closed or stale', () => {
    const blocked = [review('CHANGES_REQUESTED')]
    assert.equal(
      signals({ state: 'CLOSED', mergedByLogin: null, reviews: blocked }).unresolvedChangesRequested,
      true,
    )
    assert.equal(
      signals({ state: 'OPEN', mergedByLogin: null, reviews: blocked }).unresolvedChangesRequested,
      false,
    )
  })

  it('credits linked issues and marks default titles', () => {
    assert.equal(signals({ description: 'Fixes #12' }).linkedIssue, true)
    assert.equal(signals({ description: 'See https://github.com/org/repo/issues/9' }).linkedIssue, true)
    assert.equal(signals({ description: 'No issue here', closingIssueCount: 1 }).linkedIssue, true)
    assert.equal(signals({ description: 'No issue here' }).linkedIssue, false)
    assert.ok(signals({ title: 'Update README.md' }).hygiene < signals().hygiene)
  })

  it("weights repositories by stars and halves the weight in the author's own org", () => {
    assert.ok(signals({ repositoryStars: 0 }).repoWeight < signals({ repositoryStars: 5000 }).repoWeight)
    assert.equal(
      signals({ repositoryStars: 5000, authorAssociation: 'MEMBER' }).repoWeight,
      signals({ repositoryStars: 5000 }).repoWeight / 2,
    )
  })
})

describe('findSpamBurst', () => {
  const HOUR = 3_600_000
  /** `count` PRs to different owners, one an hour from `startHour` (hours after a fixed day). */
  const run = (count: number, startHour: number, state: 'MERGED' | 'OPEN', owner = 'owner') =>
    Array.from({ length: count }, (_, i) =>
      signals({
        repository: `${owner}-${startHour + i}/repo`,
        state,
        mergedByLogin: state === 'MERGED' ? 'maintainer' : null,
        createdAt: new Date(NOW - 60 * DAY + (startHour + i) * HOUR).toISOString(),
      }),
    )

  it('finds a burst even when a busier, mostly merged window comes first', () => {
    const merged = run(12, 0, 'MERGED')
    const spam = run(10, 24 * 10, 'OPEN')
    assert.deepEqual(findSpamBurst([...spam, ...merged]), { count: 10, owners: 10, merged: 0 })
  })

  it('checks shorter runs inside a 48-hour window', () => {
    // All 20 PRs fall within 48 hours but half are merged. The last 4 merged PRs plus the 10 unmerged
    // ones are the largest run that is still under 30% merged.
    const prs = [...run(10, 0, 'MERGED'), ...run(10, 20, 'OPEN')]
    assert.deepEqual(findSpamBurst(prs), { count: 14, owners: 14, merged: 4 })
  })

  it('ignores coordinated changes across a few owners and PRs spread over time', () => {
    const fewOwners = Array.from({ length: 12 }, (_, i) =>
      signals({
        repository: `org-${i % 3}/repo-${i}`,
        state: 'OPEN',
        mergedByLogin: null,
        createdAt: new Date(NOW - 60 * DAY + i * HOUR).toISOString(),
      }),
    )
    assert.equal(findSpamBurst(fewOwners), null)

    const spread = Array.from({ length: 12 }, (_, i) =>
      signals({
        repository: `owner-${i}/repo`,
        state: 'OPEN',
        mergedByLogin: null,
        createdAt: new Date(NOW - 60 * DAY + i * 3 * DAY).toISOString(),
      }),
    )
    assert.equal(findSpamBurst(spread), null)
  })
})
