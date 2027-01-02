export const OWN_REPO_STAR_LIMIT = 100

export const INSIDER_ROLES: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

export interface ContributionFields {
  repository: string
  state: string
  authorLogin?: string | null
  mergedByLogin?: string | null
  authorAssociation?: string | null
  repositoryStars?: number | null
}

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

export function selectContributions<T extends ContributionFields>(
  pullRequests: readonly T[],
  limit: number,
  username?: string | null,
): T[] {
  const own = findOwnRepositories(pullRequests, username)
  return pullRequests.filter((pr) => !own.has(pr.repository.toLowerCase())).slice(0, limit)
}
