import type { ScoreFlagId, Tier } from '@oswos/shared'
import type { DetectedFlag } from './scorer-flags.js'
import type { DominantChangeKind } from './scorer-judgment.js'
import type { ProfileStats } from './scorer-signals.js'

const ZERO_PR_ROAST = 'Zero external pull requests. Default avatar energy.'

const TIER_ROASTS: Record<string, string[]> = {
  npc: ['Background character in their own career.', 'Even Dependabot opens more PRs.'],
  'tutorial-hell': ['Has cloned more repos than they have pushed.', 'Still on part 3 of 47.'],
  'slop-master': ['Every PR description starts with "Certainly!".', 'Code reviews are for the weak.'],
  'commit-farmer': ['Steady maintenance work, mostly small fixes.', 'Green squares, grey matter.'],
  'actual-dev': ['Annoyingly competent.', 'We checked twice. Unfortunately legit.'],
}

function prs(count: number): string {
  return count === 1 ? '1 PR' : `${count} PRs`
}

function repos(count: number): string {
  return count === 1 ? '1 repo' : `${count} repos`
}

export interface RoastInput {
  stats: ProfileStats
  draftCount: number
  flags: DetectedFlag[]
  tier: Tier
  ranked: boolean
  uniqueRepos?: number
  avgLinesChanged?: number
  dominantKind?: DominantChangeKind | null
}

function kindRoast(
  { kind, count }: DominantChangeKind,
  total: number,
  uniqueRepos: number,
  avgLinesChanged: number,
  mergeRate: number,
): string | null {
  const scope = uniqueRepos > 0 ? ` across ${repos(uniqueRepos)}` : ''
  switch (kind) {
    case 'config_or_ci':
      return `Mostly CI and config plumbing (${count} of ${total} PRs${scope}). Keeps builds green, dodges the scary code.`
    case 'bug_fix':
      return `${count} of ${total} PRs are bug fixes averaging ${avgLinesChanged} lines. Quietly cleaning up everyone else's messes.`
    case 'feature':
    case 'refactor':
      return `Shipped ${count} ${kind === 'feature' ? 'features' : 'refactors'}${scope} at a ${Math.round(mergeRate * 100)}% merge rate. Annoyingly legit.`
    case 'docs_content':
      return `${count} of ${total} PRs focus on docs${scope}. Doing the chores nobody else wants.`
    case 'tests':
      return `${count} of ${total} PRs are test additions${scope}. Someone has to write them.`
    case 'dependency_bump':
    case 'formatting':
    case 'typo_or_wording':
      return `${count} of ${total} PRs are small maintenance tweaks${scope}. Helpful, if a little safe.`
    default:
      return null
  }
}

/** Picks the roast from the most specific evidence, quoting the profile's own numbers. */
export function pickRoast({
  stats,
  draftCount,
  flags,
  tier,
  ranked,
  uniqueRepos = 0,
  avgLinesChanged = 0,
  dominantKind = null,
}: RoastInput): string {
  const total = stats.prCount
  if (total === 0) {
    return draftCount === 0
      ? ZERO_PR_ROAST
      : `${draftCount === 1 ? '1 draft PR' : `${draftCount} draft PRs`} and nothing ready for review. Commitment issues.`
  }

  const has = (id: ScoreFlagId) => flags.some((flag) => flag.id === id)

  if (stats.spamBurst) {
    const { count, owners, merged } = stats.spamBurst
    return `${count} PRs to ${owners} different owners in 48 hours, ${merged === 0 ? 'none' : merged} merged. Spray and pray.`
  }

  if (has('maintainer-flagged')) {
    return `Maintainers called ${stats.maintainerFlaggedCount} PRs spam, low-effort or AI-generated. Tough crowd, fair point.`
  }

  if (has('practice-repos')) {
    return `${stats.practiceRepoCount} of ${total} PRs went to practice repos. Still in the tutorial.`
  }

  if (has('typo-farmer')) {
    return stats.defaultTitleCount * 2 >= total
      ? `${stats.defaultTitleCount} of ${total} PRs have titles like "Update README.md". Bold career choice.`
      : `${stats.tinyOrDocsCount} of ${total} PRs are tiny or docs-only. Farming typo fixes across open source.`
  }

  if (has('self-merger')) {
    return `Merged ${prs(stats.selfMergedCount)} of their own, personally. Code review is for other people.`
  }

  if (has('ai-boilerplate')) {
    return stats.unsupportedClaimsCount > 0
      ? `${stats.unsupportedClaimsCount} PR descriptions promise changes the diff never delivers. Confident fiction.`
      : `${stats.aiMarkerCount} of ${total} PR descriptions credit an AI tool. At least it's honest.`
  }

  const notMerged = stats.verdictCount - stats.acceptedCount
  if (stats.verdictCount >= 5 && stats.mergeRate < 0.3) {
    return `${notMerged} of ${stats.verdictCount} PRs closed or left hanging. Maintainers have spoken.`
  }

  if (total >= 3 && stats.emptyDescriptionCount / total >= 0.6) {
    return `${stats.emptyDescriptionCount} of ${total} PR descriptions are empty or untouched templates. Maintainers love a good mystery.`
  }

  if (stats.unresolvedChangesRequestedCount >= 2) {
    return `Reviewers requested changes on ${stats.unresolvedChangesRequestedCount} PRs that never landed. Reading the diff first is allowed.`
  }

  if (!ranked) {
    return stats.verdictCount === 0
      ? 'No PR has been merged or closed yet. The jury is still out.'
      : `Only ${prs(stats.verdictCount)} with a verdict so far. The jury is still out.`
  }

  if (dominantKind) {
    const specific = kindRoast(dominantKind, total, uniqueRepos, avgLinesChanged, stats.mergeRate)
    if (specific) return specific
  }

  if (uniqueRepos > 0) {
    const closing = tier.id === 'actual-dev' ? 'Annoyingly competent.' : 'Steady maintenance work.'
    return `${stats.mergedCount} of ${total} PRs merged across ${repos(uniqueRepos)}, averaging ${avgLinesChanged} lines each. ${closing}`
  }

  const options = TIER_ROASTS[tier.id] ?? ['No comment.']
  const seed = total * 31 + stats.verdictCount * 7 + stats.acceptedCount * 13
  return options[seed % options.length]
}
