import { selectContributions } from './contributions.js'
import { createGitHubRequest, type GitHubClientOptions, type GitHubRequest } from './github-request.js'

export const MAX_PULL_REQUESTS = 30
/** GitHub's largest page. The scorer reads the file list to skip lockfiles and generated code. */
const MAX_FILES = 100

const pageInfoFields = 'pageInfo { hasNextPage endCursor }'
// The author's type and role tell bot and maintainer comments apart from everyone else's.
const commentFields = 'id author { login __typename } authorAssociation body createdAt url'
const inlineCommentFields = `${commentFields} path line`
const reviewFields = `
  id
  author { login __typename }
  authorAssociation
  body
  state
  submittedAt
  comments(first: 5) {
    ${pageInfoFields}
    nodes { ${inlineCommentFields} }
  }
`

const viewerPullRequestsQuery = `
  query ViewerPullRequests($after: String) {
    viewer {
      id
      pullRequests(first: 30, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) {
        ${pageInfoFields}
        nodes {
          githubId: id
          repository { nameWithOwner description stargazerCount owner { id } }
          author { login }
          number
          title
          url
          state
          isDraft
          authorAssociation
          mergedBy { login }
          description: body
          additions
          deletions
          changedFiles
          createdAt
          updatedAt
          closedAt
          mergedAt
          closingIssuesReferences(first: 1) { totalCount }
          files(first: ${MAX_FILES}) { nodes { path additions deletions } }
          reviews(first: 5) {
            ${pageInfoFields}
            nodes { ${reviewFields} }
          }
          comments(first: 10) {
            ${pageInfoFields}
            nodes { ${commentFields} }
          }
        }
      }
    }
  }
`

// Same shape as the viewer query, for scanning a public profile by login.
const userPullRequestsQuery = viewerPullRequestsQuery
  .replace(
    'query ViewerPullRequests($after: String)',
    'query UserPullRequests($login: String!, $after: String)',
  )
  .replace('viewer {', 'viewer: user(login: $login) {')

export type FetchPullRequestOptions = GitHubClientOptions & {
  /** GitHub login to scan. Without it, the token owner is scanned. */
  login?: string
}

const pullRequestReviewsQuery = `
  query PullRequestReviews($id: ID!, $after: String!) {
    node(id: $id) {
      ... on PullRequest {
        reviews(first: 50, after: $after) {
          ${pageInfoFields}
          nodes { ${reviewFields} }
        }
      }
    }
  }
`

const pullRequestCommentsQuery = `
  query PullRequestComments($id: ID!, $after: String!) {
    node(id: $id) {
      ... on PullRequest {
        comments(first: 50, after: $after) {
          ${pageInfoFields}
          nodes { ${commentFields} }
        }
      }
    }
  }
`

const reviewCommentsQuery = `
  query ReviewComments($id: ID!, $after: String!) {
    node(id: $id) {
      ... on PullRequestReview {
        comments(first: 50, after: $after) {
          ${pageInfoFields}
          nodes { ${inlineCommentFields} }
        }
      }
    }
  }
`

interface PageInfo {
  hasNextPage: boolean
  endCursor: string | null
}

interface Connection<T> {
  nodes: (T | null)[] | null
  pageInfo: PageInfo
}

interface Comment {
  id: string
  /** `__typename` is "Bot" for apps such as Copilot or Dependabot. */
  author: { login: string; __typename?: string } | null
  /** The commenter's relationship to the repository, such as MEMBER or CONTRIBUTOR. */
  authorAssociation?: string
  body: string
  createdAt: string
  url: string
}

interface ReviewComment extends Comment {
  path: string
  line: number | null
}

interface Review {
  id: string
  /** `__typename` is "Bot" for apps such as Copilot or Dependabot. */
  author: { login: string; __typename?: string } | null
  authorAssociation?: string
  body: string
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING'
  submittedAt: string | null
  comments: Connection<ReviewComment>
}

export interface ChangedFile {
  path: string
  additions: number
  deletions: number
}

export interface GitHubPullRequest {
  githubId: string
  repository: string
  number: number
  title: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  description: string
  additions: number
  deletions: number
  changedFiles: number
  createdAt: string
  updatedAt: string
  closedAt: string | null
  mergedAt: string | null
  // Scoring signals. Null when GitHub leaves a field out.
  isDraft: boolean | null
  authorLogin: string | null
  mergedByLogin: string | null
  /** The author's relationship to the repository, such as CONTRIBUTOR or MEMBER. */
  authorAssociation: string | null
  repositoryStars: number | null
  repositoryDescription: string | null
  closingIssueCount: number | null
  /** The first 100 changed files. */
  files: ChangedFile[] | null
  reviews: Connection<Review> | null
  comments: Connection<Comment>
}

type SignalField =
  | 'isDraft'
  | 'authorLogin'
  | 'mergedByLogin'
  | 'authorAssociation'
  | 'repositoryStars'
  | 'repositoryDescription'
  | 'closingIssueCount'
  | 'files'

type PullRequestNode = Omit<GitHubPullRequest, 'repository' | SignalField> & {
  repository: {
    nameWithOwner: string
    description?: unknown
    stargazerCount?: unknown
    owner: { id: string }
  }
  isDraft?: unknown
  author?: { login?: unknown } | null
  mergedBy?: { login?: unknown } | null
  authorAssociation?: unknown
  closingIssuesReferences?: { totalCount?: unknown } | null
  files?: { nodes?: unknown } | null
}

export interface GitHubPullRequestPage {
  pullRequests: GitHubPullRequest[]
  pageInfo: PageInfo
}

export interface GitHubPullRequestDetails extends Omit<GitHubPullRequest, 'comments' | 'reviews'> {
  comments: Comment[]
  reviews: (Omit<Review, 'comments'> & { comments: ReviewComment[] })[]
}

function validConnection<T>(connection: Connection<T> | null | undefined): connection is Connection<T> {
  return (
    !!connection &&
    (connection.nodes === null || Array.isArray(connection.nodes)) &&
    typeof connection.pageInfo?.hasNextPage === 'boolean' &&
    (connection.pageInfo.endCursor === null || typeof connection.pageInfo.endCursor === 'string')
  )
}

const stringOrNull = (value: unknown) => (typeof value === 'string' ? value : null)
const countOrNull = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

function changedFiles(value: unknown): ChangedFile[] | null {
  if (!Array.isArray(value)) return null
  const files: ChangedFile[] = []
  for (const file of value as { path?: unknown; additions?: unknown; deletions?: unknown }[]) {
    const additions = countOrNull(file?.additions)
    const deletions = countOrNull(file?.deletions)
    if (typeof file?.path === 'string' && additions !== null && deletions !== null) {
      files.push({ path: file.path, additions, deletions })
    }
  }
  return files
}

/** Flattens the scoring fields. A missing or malformed field becomes null instead of failing the scan. */
function toPullRequest(node: PullRequestNode): GitHubPullRequest {
  const {
    repository,
    isDraft,
    author,
    mergedBy,
    authorAssociation,
    closingIssuesReferences,
    files,
    ...pullRequest
  } = node
  return {
    ...pullRequest,
    repository: repository.nameWithOwner,
    isDraft: typeof isDraft === 'boolean' ? isDraft : null,
    authorLogin: stringOrNull(author?.login),
    mergedByLogin: stringOrNull(mergedBy?.login),
    authorAssociation: stringOrNull(authorAssociation),
    repositoryStars: countOrNull(repository.stargazerCount),
    repositoryDescription: stringOrNull(repository.description),
    closingIssueCount: countOrNull(closingIssuesReferences?.totalCount),
    files: changedFiles(files?.nodes),
  }
}

function nextCursor(pageInfo: PageInfo, seen: Set<string>): string | null {
  if (!pageInfo.hasNextPage) return null
  const cursor = pageInfo.endCursor
  if (!cursor || seen.has(cursor)) throw new Error('GitHub GraphQL returned a missing or repeated cursor')
  seen.add(cursor)
  return cursor
}

async function readPullRequestPage(
  graphql: GitHubRequest,
  after: string | null,
  login?: string,
): Promise<GitHubPullRequestPage> {
  const { viewer } = await graphql<{
    viewer?: { id: string; pullRequests: Connection<PullRequestNode> } | null
  }>(login ? userPullRequestsQuery : viewerPullRequestsQuery, login ? { login, after } : { after })
  const connection = viewer?.pullRequests
  if (typeof viewer?.id !== 'string' || !validConnection(connection)) {
    throw new Error('GitHub GraphQL response is missing pull request data')
  }
  const pullRequests: GitHubPullRequest[] = []
  for (const node of connection.nodes ?? []) {
    if (node === null) continue

    const { repository } = node
    if (typeof repository?.owner?.id !== 'string' || typeof repository.nameWithOwner !== 'string') {
      throw new Error('GitHub GraphQL response is missing repository ownership data')
    }
    if (repository.owner.id !== viewer.id) {
      pullRequests.push(toPullRequest(node))
    }
  }

  return { pullRequests, pageInfo: connection.pageInfo }
}

export function fetchPullRequestPage(
  accessToken: string,
  options: FetchPullRequestOptions = {},
): Promise<GitHubPullRequestPage> {
  return readPullRequestPage(createGitHubRequest(accessToken, options), null, options.login)
}

async function collectConnection<T extends { id: string }>(
  firstPage: Connection<T>,
  loadPage: (cursor: string) => Promise<Connection<T> | null | undefined>,
): Promise<T[]> {
  const seen = new Set<string>()
  const entries = new Map<string, T>()
  let page: Connection<T> | null | undefined = firstPage
  while (validConnection(page)) {
    for (const node of page.nodes ?? []) {
      if (node && !entries.has(node.id)) entries.set(node.id, node)
    }
    const cursor = nextCursor(page.pageInfo, seen)
    if (cursor === null) return [...entries.values()]
    page = await loadPage(cursor)
  }
  throw new Error('GitHub GraphQL response is missing review or comment data')
}

async function collectPullRequestDetails(
  graphql: GitHubRequest,
  { comments: firstComments, reviews: firstReviews, ...pullRequest }: GitHubPullRequest,
): Promise<GitHubPullRequestDetails> {
  const id = pullRequest.githubId
  const comments = await collectConnection(firstComments, async (after) => {
    const { node } = await graphql<{ node?: { comments?: Connection<Comment> } | null }>(
      pullRequestCommentsQuery,
      { id, after },
    )
    return node?.comments
  })
  const reviewPages =
    firstReviews === null
      ? []
      : await collectConnection(firstReviews, async (after) => {
          const { node } = await graphql<{ node?: { reviews?: Connection<Review> | null } | null }>(
            pullRequestReviewsQuery,
            { id, after },
          )
          return node?.reviews
        })
  const reviews: GitHubPullRequestDetails['reviews'] = []
  for (const { comments: firstInlineComments, ...review } of reviewPages) {
    const inlineComments = await collectConnection(firstInlineComments, async (after) => {
      const { node } = await graphql<{ node?: { comments?: Connection<ReviewComment> } | null }>(
        reviewCommentsQuery,
        { id: review.id, after },
      )
      return node?.comments
    })
    reviews.push({ ...review, comments: inlineComments })
  }
  return { ...pullRequest, comments, reviews }
}

export async function fetchRecentPullRequests(
  accessToken: string,
  options: FetchPullRequestOptions = {},
): Promise<GitHubPullRequestDetails[]> {
  const graphql = createGitHubRequest(accessToken, options)
  const seen = new Set<string>()
  const candidates = new Map<string, GitHubPullRequest>()
  let selected: GitHubPullRequest[] = []
  let after: string | null = null

  // Count distinct PRs outside the user's own repos rather than the unfiltered page size. A later page can
  // show that a repo is the user's own, so the selection is rebuilt from every PR seen so far.
  do {
    const page = await readPullRequestPage(graphql, after, options.login)
    for (const pr of page.pullRequests) {
      if (!candidates.has(pr.githubId)) candidates.set(pr.githubId, pr)
    }
    selected = selectContributions([...candidates.values()], MAX_PULL_REQUESTS, options.login)
    if (selected.length === MAX_PULL_REQUESTS) break
    after = nextCursor(page.pageInfo, seen)
  } while (after !== null)

  const pullRequests: GitHubPullRequestDetails[] = []
  for (const pr of selected) {
    pullRequests.push(await collectPullRequestDetails(graphql, pr))
  }
  return pullRequests
}
