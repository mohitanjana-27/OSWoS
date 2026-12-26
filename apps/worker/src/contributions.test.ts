import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  findOwnRepositories,
  OWN_REPO_STAR_LIMIT,
  selectContributions,
  type ContributionFields,
} from './contributions.js'

function makePr(repository: string, overrides: Partial<ContributionFields> = {}): ContributionFields {
  return {
    repository,
    state: 'MERGED',
    authorLogin: 'octocat',
    mergedByLogin: 'maintainer',
    authorAssociation: 'CONTRIBUTOR',
    repositoryStars: 10,
    ...overrides,
  }
}

const own = (prs: ContributionFields[], username?: string) => [...findOwnRepositories(prs, username)].sort()

describe('findOwnRepositories', () => {
  it('finds small repos where the author is an owner, member or collaborator', () => {
    const roles = ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'NONE']
    const prs = roles.map((role, i) => makePr(`org/repo-${i}`, { authorAssociation: role }))
    assert.deepEqual(own(prs), ['org/repo-0', 'org/repo-1', 'org/repo-2'])
  })

  it('finds small repos where the author merged their own PR, and drops all their PRs there', () => {
    const prs = [
      makePr('Friend/Tool', { state: 'OPEN', mergedByLogin: null }),
      makePr('friend/tool', { mergedByLogin: 'OctoCat' }),
      makePr('other/lib'),
    ]
    assert.deepEqual(own(prs), ['friend/tool'])
    assert.deepEqual(
      selectContributions(prs, 30).map(({ repository }) => repository),
      ['other/lib'],
    )
  })

  it(`keeps repos with ${OWN_REPO_STAR_LIMIT} or more stars`, () => {
    const prs = [
      makePr('big/framework', { authorAssociation: 'MEMBER', repositoryStars: OWN_REPO_STAR_LIMIT }),
      makePr('big/framework', { mergedByLogin: 'octocat', repositoryStars: 5000 }),
      makePr('small/app', { authorAssociation: 'MEMBER', repositoryStars: OWN_REPO_STAR_LIMIT - 1 }),
    ]
    assert.deepEqual(own(prs), ['small/app'])
  })

  it('treats unknown stars as small and falls back to the username for the author', () => {
    assert.deepEqual(own([makePr('a/b', { authorAssociation: 'COLLABORATOR', repositoryStars: null })]), [
      'a/b',
    ])

    const stored = makePr('c/d', { authorLogin: null, mergedByLogin: 'OctoCat', authorAssociation: null })
    assert.deepEqual(own([stored], 'octocat'), ['c/d'])
    assert.deepEqual(own([stored]), [])

    // With no author login and no merger, nothing marks the repo as the user's own.
    const unknown = makePr('e/f', { authorLogin: null, mergedByLogin: null, authorAssociation: null })
    assert.deepEqual(own([unknown]), [])
  })
})

describe('selectContributions', () => {
  it('keeps the input order and takes at most the limit', () => {
    const prs = Array.from({ length: 5 }, (_, i) => makePr(`org/repo-${i}`))
    assert.deepEqual(selectContributions(prs, 3), prs.slice(0, 3))
  })
})
