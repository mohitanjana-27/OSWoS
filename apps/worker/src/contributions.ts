/**
 * Decides which PRs count as contributions to other people's open-source projects. The fetcher already skips
 * repos owned by the user's own account. This also skips small repos the user runs some other way, such as a
 * team project on a friend's account where they are a collaborator and merge their own work.
 */

/** Repos with at least this many stars count as established projects, even when the user has write access. */
export const OWN_REPO_STAR_LIMIT = 100

/** GitHub's author roles for the repo's owner, a member of the org that owns it, and an invited collaborator. */
export const INSIDER_ROLES: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

export interface ContributionFields {
  repository: string
  state: string
  authorLogin?: string | null
  mergedByLogin?: string | null
  authorAssociation?: string | null
  repositoryStars?: number | null
}

/**
 * Lowercased names of repos the user runs: under the star limit, and GitHub lists the user as an owner, member
 * or collaborator there, or they merged their own PR there. A repo with no known star count is treated as small.
 */
export function findOwnRepositories(
  pullRequests: readonly ContributionFields[],
  username?: string | null,
): Set<string> {
  const stars = new Map<string, number>()
  const runByUser = new Set<string>()
  for (const pr of pullRequests) {
    const repo = pr.repository.toLowerCase()
    if (typeof pr.repositoryStars === 'number') {
      stars.set(repo, Math.max(stars.get(repo) ?? 0, pr.repositoryStars))
    }
    const author = (pr.authorLogin ?? username ?? '').toLowerCase()
    const selfMerged = pr.state === 'MERGED' && author !== '' && pr.mergedByLogin?.toLowerCase() === author
    if (selfMerged || INSIDER_ROLES.has(pr.authorAssociation ?? '')) runByUser.add(repo)
  }
  return new Set([...runByUser].filter((repo) => (stars.get(repo) ?? 0) < OWN_REPO_STAR_LIMIT))
}

/** The first `limit` PRs outside the user's own repos, in input order. Pass PRs newest first. */
export function selectContributions<T extends ContributionFields>(
  pullRequests: readonly T[],
  limit: number,
  username?: string | null,
): T[] {
  const own = findOwnRepositories(pullRequests, username)
  return pullRequests.filter((pr) => !own.has(pr.repository.toLowerCase())).slice(0, limit)
}
