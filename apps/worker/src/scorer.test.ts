import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SCORE_COMPONENTS, tierForScore } from '@oswos/shared'
import { roundParts, scorePullRequests, type ComputedScore, type ScorablePullRequest } from './scorer.js'

const NOW = Date.parse('2026-12-10T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const GOOD_DESCRIPTION =
  'Refactors the tokenizer loop to avoid allocating intermediate arrays on every pass, and adds unit tests for the edge cases.'
const TEMPLATE =
  '<!-- Thanks for contributing! Describe your change below. -->\n\n## Description\n\n## Checklist\n- [ ] Tests added\n- [ ] Docs updated'
const BOILERPLATE =
  '## Summary\n\nThis PR updates the documentation to improve clarity and readability for new contributors.\n\n## Changes\n- Improved wording'
// [additions, deletions] from a 4-line fix up to a 3,300-line change.
const SIZES = [
  [3, 1],
  [8, 2],
  [40, 10],
  [200, 50],
  [900, 300],
  [2500, 800],
] as const

let sequence = 0

function makePr({ ageDays = 60, ...overrides }: Partial<ScorablePullRequest> & { ageDays?: number } = {}) {
  sequence += 1
  const pr: ScorablePullRequest = {
    githubId: `PR_${sequence}`,
    repository: 'org/repo',
    title: 'Improve parser performance',
    state: 'MERGED',
    description: GOOD_DESCRIPTION,
    additions: 120,
    deletions: 45,
    changedFiles: 4,
    createdAt: new Date(NOW - ageDays * DAY).toISOString(),
    reviews: [],
    isDraft: false,
    authorLogin: 'octocat',
    mergedByLogin: 'maintainer',
    ...overrides,
  }
  return pr
}

const open = { state: 'OPEN', mergedByLogin: null } as const
const closed = { state: 'CLOSED', mergedByLogin: null } as const

function review(state: string, login = 'maintainer', minute = 0, type = 'User') {
  return {
    author: { login, __typename: type },
    state,
    submittedAt: new Date(NOW - 50 * DAY + minute * 60_000).toISOString(),
  }
}

function times<T>(count: number, make: (index: number) => T): T[] {
  return Array.from({ length: count }, (_, index) => make(index))
}

function score(prs: ScorablePullRequest[]): ComputedScore {
  return scorePullRequests(prs, { username: 'octocat', now: NOW })
}

function partsSum(result: ComputedScore): number {
  return SCORE_COMPONENTS.reduce((sum, { key }) => sum + result.metrics.breakdown[key], 0)
}

const flagIds = (result: ComputedScore) => (result.metrics.flags ?? []).map(({ id }) => id)

const coreContributor = () =>
  times(30, (i) =>
    makePr({
      repository: 'bigproject/core',
      repositoryStars: 15_000,
      additions: SIZES[i % 6][0],
      deletions: SIZES[i % 6][1],
      description: `Fixes #${1000 + i}. Context is in the issue.`,
      reviews:
        i % 2 === 0
          ? [review('CHANGES_REQUESTED', 'maintainer', 1), review('APPROVED', 'maintainer', 2)]
          : [
              review('COMMENTED', 'maintainer', 1),
              review('COMMENTED', 'other', 2),
              review('APPROVED', 'maintainer', 3),
            ],
      ageDays: 40 + i * 10,
    }),
  )

const typoFarmer = () =>
  times(20, (i) =>
    makePr({
      title: 'Update README.md',
      repository: `project-${i}/repo`,
      repositoryStars: 50,
      additions: 1,
      deletions: 1,
      changedFiles: 1,
      files: [{ path: 'README.md', additions: 1, deletions: 1 }],
      description: TEMPLATE,
      reviews: [review('APPROVED')],
    }),
  )

/** 30 PRs to 30 owners, one merged. `ageDays` is when the burst happened; omit it to spread the PRs out. */
const spammer = (ageDays?: number) =>
  times(30, (i) =>
    makePr({
      ...(i === 0 ? {} : open),
      repository: `target-${i}/repo`,
      additions: 40,
      deletions: 20,
      description: BOILERPLATE,
      ageDays: ageDays === undefined ? 35 + i * 5 : ageDays + (i % 2),
    }),
  )

describe('scorePullRequests', () => {
  it('returns 0, NPC and unranked when there are no external PRs', () => {
    const result = score([])
    assert.equal(result.score, 0)
    assert.equal(result.tier.id, 'npc')
    assert.equal(result.ranked, false)
    assert.equal(result.metrics.prCount, 0)
    assert.match(result.roast, /Zero external pull requests/)
  })

  it('ranks a core contributor to one big project as an Actual Developer', () => {
    const result = score(coreContributor())
    assert.equal(result.tier.id, 'actual-dev')
    assert.equal(result.ranked, true)
    assert.deepEqual(flagIds(result), [])
    // Being asked for changes and then merged is a normal review, not a penalty.
    assert.ok(result.metrics.breakdown.reviewReception >= 9)
  })

  it('ranks the core contributor above the typo farmer, and the typo farmer above the spammer', () => {
    const core = score(coreContributor()).score
    const farmer = score(typoFarmer()).score
    const spam = score(spammer()).score
    assert.ok(core > farmer && farmer > spam, `Expected ${core} > ${farmer} > ${spam}`)
  })

  it('keeps a typo farmer below Actual Developer and says why', () => {
    const farmer = score(typoFarmer())
    assert.ok(flagIds(farmer).includes('typo-farmer'))
    assert.notEqual(farmer.tier.id, 'actual-dev')
    assert.equal(farmer.metrics.emptyDescriptionCount, 20, 'an untouched template is an empty description')
    assert.equal(farmer.metrics.defaultTitleCount, 20)
    assert.match(farmer.roast, /20 of 20 PRs have titles like "Update README\.md"/)
  })

  it('caps the score at the top of the tier a flag describes', () => {
    // Tiny code fixes that are otherwise spotless: merged, approved, linked to issues, popular repos.
    const prs = times(30, (i) =>
      makePr({
        repository: `popular-${i}/repo`,
        repositoryStars: 10_000,
        additions: 6,
        deletions: 3,
        description: `Fixes #${i + 1}. ${GOOD_DESCRIPTION}`,
        reviews: [review('APPROVED')],
      }),
    )
    const result = score(prs)
    assert.ok((result.metrics.rawScore ?? 0) > 80)
    assert.equal(result.score, 80)
    assert.equal(result.tier.id, 'commit-farmer')
    assert.equal(result.metrics.cap?.flag, 'typo-farmer')
    assert.equal(result.metrics.cap?.limit, 80)
  })

  it('counts open PRs older than 30 days against the merge rate', () => {
    const result = score(spammer())
    assert.equal(result.ranked, true)
    assert.equal(result.metrics.staleOpenCount, 29)
    // 1 merge out of 1 + 29 × 0.5 weighted verdicts.
    assert.equal(result.metrics.mergeRate, Math.round((1 / 15.5) * 1000) / 1000)
    assert.ok(result.score <= 60, `Expected a low score, got ${result.score}`)
    assert.match(result.roast, /29 of 30 PRs closed or left hanging/)
  })

  it('names a spam burst even after a busier stretch of merged PRs', () => {
    const merged = times(12, (i) =>
      makePr({
        repository: `merged-${i}/repo`,
        createdAt: new Date(NOW - 90 * DAY + i * 3_600_000).toISOString(),
      }),
    )
    const result = score([...merged, ...spammer(40).slice(1)])
    assert.ok(flagIds(result).includes('spam-burst'))
    assert.match(result.roast, /29 PRs to 29 different owners in 48 hours, none merged/)
  })

  it('does not judge recent open PRs, but names a burst and caps it', () => {
    const result = score(spammer(7))
    assert.equal(result.metrics.verdictCount, 1)
    assert.equal(result.ranked, false)
    assert.ok(flagIds(result).includes('spam-burst'))
    assert.equal(result.metrics.cap?.limit, 60)
    assert.equal(result.score, 60)
    assert.match(result.roast, /30 PRs to 30 different owners in 48 hours, 1 merged/)

    const later = score(spammer(60))
    assert.equal(later.ranked, true, 'the same burst is ranked once its PRs go stale')
    assert.ok(later.score < result.score)
  })

  it('leaves PRs the author merged themselves out of the merge rate and reach', () => {
    const prs = times(15, (i) =>
      makePr({ repository: `my-org/repo-${i % 5}`, mergedByLogin: 'OctoCat', authorAssociation: 'MEMBER' }),
    )
    const result = score(prs)
    assert.equal(result.metrics.selfMergedCount, 15)
    assert.equal(result.metrics.verdictCount, 0)
    assert.equal(result.ranked, false)
    assert.equal(result.metrics.breakdown.reach, 0)
    assert.ok(flagIds(result).includes('self-merger'))
    assert.match(result.roast, /Code review is for other people/)
  })

  it('leaves lockfiles out of code substance', () => {
    const lockfileBumps = times(10, (i) =>
      makePr({
        repository: `project-${i % 5}/repo`,
        additions: 250,
        deletions: 50,
        changedFiles: 2,
        files: [
          { path: 'package-lock.json', additions: 248, deletions: 47 },
          { path: 'package.json', additions: 2, deletions: 3 },
        ],
      }),
    )
    const features = times(10, (i) =>
      makePr({ repository: `project-${i % 5}/repo`, additions: 1600, deletions: 400 }),
    )
    const bumps = score(lockfileBumps)
    assert.equal(bumps.metrics.avgLinesChanged, 5)
    assert.equal(bumps.metrics.tinyPrCount, 10)
    assert.ok(bumps.metrics.breakdown.substance < score(features).metrics.breakdown.substance)
    assert.ok(bumps.score < score(features).score)
  })

  it('does not judge drafts', () => {
    const merged = times(3, (i) => makePr({ repository: `org-${i}/repo` }))
    const drafts = times(5, () =>
      makePr({ ...open, isDraft: true, description: '', additions: 1, deletions: 0 }),
    )
    const withDrafts = score([...merged, ...drafts])
    assert.equal(withDrafts.metrics.draftCount, 5)
    assert.equal(withDrafts.metrics.prCount, 3)
    assert.equal(withDrafts.score, score(merged).score)
    assert.match(score(drafts).roast, /5 draft PRs and nothing ready for review/)
  })

  it('needs three PRs with a verdict before ranking a profile', () => {
    const prs = times(3, (i) => makePr({ repository: `org-${i}/repo` }))
    assert.equal(score(prs.slice(0, 2)).ranked, false)
    assert.match(score(prs.slice(0, 2)).roast, /Only 2 PRs with a verdict so far/)
    assert.equal(score(prs).ranked, true)
  })

  it('does not lower the score for an extra merged small fix', () => {
    const good = [
      makePr({ reviews: [review('APPROVED')] }),
      makePr({ repository: 'other/repo' }),
      makePr({ repository: 'third/repo' }),
    ]
    const withFix = [...good, makePr({ additions: 4, deletions: 1 })]
    assert.ok(score(withFix).score >= score(good).score)
  })

  it('never lowers the score as a small PR grows next to larger ones', () => {
    const strong = times(5, (i) => makePr({ repository: `org-${i}/repo`, reviews: [review('APPROVED')] }))
    let previous = -1
    for (let lines = 0; lines <= 120; lines += 1) {
      const small = makePr({ repository: 'small/repo', additions: lines, deletions: 0 })
      const current = score([...strong, small]).metrics.rawScore ?? -1
      assert.ok(current >= previous, `${lines} lines scored ${current}, below ${previous}`)
      previous = current
    }
  })

  it('flags profiles of mostly docs-only PRs, whatever their size', () => {
    const docs = times(6, (i) =>
      makePr({
        repository: `docs-${i}/repo`,
        additions: 40,
        deletions: 5,
        changedFiles: 1,
        files: [{ path: 'README.md', additions: 40, deletions: 5 }],
      }),
    )
    const result = score(docs)
    assert.ok(flagIds(result).includes('typo-farmer'))
    assert.equal(result.metrics.tinyPrCount, 0)
    assert.match(result.roast, /6 of 6 PRs are tiny or docs-only/)
  })

  it('moves at most a point across the old size and description thresholds', () => {
    const profile = (overrides: Partial<ScorablePullRequest>) =>
      score(times(5, (i) => makePr({ repository: `org-${i}/repo`, ...overrides }))).score
    assert.ok(
      Math.abs(profile({ additions: 9, deletions: 0 }) - profile({ additions: 10, deletions: 0 })) <= 1,
    )
    assert.ok(
      Math.abs(profile({ description: 'a'.repeat(100) }) - profile({ description: 'a'.repeat(101) })) <= 1,
    )
  })

  it('scores each PR once from human reviews', () => {
    const approved = () => makePr({ reviews: [review('APPROVED')] })
    const reception = (first: ScorablePullRequest) =>
      score([first, approved(), approved()]).metrics.breakdown.reviewReception

    const oneComment = makePr({ reviews: [review('COMMENTED')] })
    const tenComments = makePr({ reviews: times(10, (i) => review('COMMENTED', `reviewer-${i}`, i)) })
    assert.equal(reception(tenComments), reception(oneComment))

    const changesThenApproval = makePr({
      reviews: [review('CHANGES_REQUESTED', 'maintainer', 1), review('APPROVED', 'maintainer', 2)],
    })
    assert.equal(reception(changesThenApproval), reception(approved()))

    const botOnly = makePr({ reviews: [review('COMMENTED', 'copilot-pull-request-reviewer', 0, 'Bot')] })
    assert.equal(reception(botOnly), reception(makePr()))
    assert.equal(score([botOnly]).metrics.botReviewCount, 1)
  })

  it('ignores self-reviews and pending reviews', () => {
    const pr = makePr({
      authorLogin: null,
      reviews: [
        review('COMMENTED', 'OctoCat'),
        { ...review('APPROVED'), state: 'PENDING', submittedAt: null },
      ],
    })
    const result = score([pr])
    assert.equal(result.metrics.approvedReviews, 0)
    assert.equal(result.metrics.changesRequestedReviews, 0)
    // With no outside review, review reception stays at the neutral midpoint.
    assert.equal(result.metrics.breakdown.reviewReception, 5)
  })

  it('credits linked issues and ignores PR template scaffolding', () => {
    const hygiene = (description: string) =>
      score(times(3, (i) => makePr({ repository: `org-${i}/repo`, description }))).metrics.breakdown.hygiene
    assert.ok(hygiene('Fixes #128.') > hygiene('Fixed a bug.'))
    assert.equal(hygiene(TEMPLATE), hygiene(''))
  })

  it('roasts change requests on PRs that never landed', () => {
    const prs = times(3, (i) =>
      makePr({ ...closed, repository: `org-${i}/repo`, reviews: [review('CHANGES_REQUESTED')] }),
    )
    assert.match(score(prs).roast, /Reviewers requested changes on 3 PRs that never landed/)
  })

  it('scores PRs stored before scoring version 2', () => {
    const legacy = times(4, (i) => {
      const pr = makePr({ repository: `org-${i}/repo`, reviews: [review('COMMENTED', 'octocat')] })
      delete pr.isDraft
      delete pr.authorLogin
      delete pr.mergedByLogin
      delete pr.changedFiles
      return pr
    })
    const result = score(legacy)
    assert.equal(result.ranked, true)
    assert.equal(result.metrics.selfMergedCount, 0)
    // The username stands in for the missing author login, so the author's own review is skipped.
    assert.equal(result.metrics.breakdown.reviewReception, 5)
  })

  it('keeps the breakdown, cap, score and tier consistent', () => {
    let seed = 7
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 4294967296
    }
    const states = [{}, closed, open] as const
    for (let run = 0; run < 300; run += 1) {
      const prs = times(Math.floor(random() * 31), () =>
        makePr({
          ...states[Math.floor(random() * 3)],
          repository: `org-${Math.floor(random() * 8)}/repo`,
          repositoryStars: Math.floor(10 ** (random() * 5)),
          additions: Math.floor(random() ** 3 * 2000),
          deletions: Math.floor(random() ** 3 * 500),
          description: 'word '.repeat(Math.floor(random() * 40)),
          isDraft: random() < 0.1,
          ageDays: Math.floor(random() * 400),
          reviews: times(Math.floor(random() * 3), (k) =>
            review(
              ['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED', 'DISMISSED'][Math.floor(random() * 4)],
              `r${k}`,
              k,
            ),
          ),
        }),
      )
      const result = score(prs)
      assert.equal(partsSum(result), result.metrics.rawScore)
      for (const { key, max } of SCORE_COMPONENTS) {
        assert.ok(result.metrics.breakdown[key] >= 0 && result.metrics.breakdown[key] <= max)
      }
      assert.equal(result.score, result.metrics.cap ? result.metrics.cap.limit : result.metrics.rawScore)
      assert.deepEqual(result.tier, tierForScore(result.score))
    }
  })
})

describe('roundParts', () => {
  it('rounds parts so they add up to the rounded total', () => {
    // Two merged PRs in two repos under the old formula: the parts rounded on their own added up to 73.
    const parts = roundParts({
      mergeRate: 26.6,
      reach: 5.8667,
      substance: 20,
      hygiene: 15,
      reviewReception: 5,
    })
    assert.deepEqual(parts, { mergeRate: 26, reach: 6, substance: 20, hygiene: 15, reviewReception: 5 })
  })
})
