import type { ScoreFlagId, Tier } from '@oswos/shared'
import type { DetectedFlag } from './scorer-flags.js'
import type { ProfileStats } from './scorer-signals.js'

const ZERO_PR_ROAST = 'Zero external pull requests. Default avatar energy.'

const TIER_ROASTS: Record<string, string[]> = {
  npc: ['Background character in their own career.', 'Even Dependabot opens more PRs.'],
  'tutorial-hell': ['Has cloned more repos than they have pushed.', 'Still on part 3 of 47.'],
  'slop-master': ['Every PR description starts with "Certainly!".', 'Code reviews are for the weak.'],
  'commit-farmer': ['365-day streak, 300 of them on the README.', 'Green squares, grey matter.'],
  'actual-dev': ['Annoyingly competent.', 'We checked twice. Unfortunately legit.'],
}

function prs(count: number): string {
  return count === 1 ? '1 PR' : `${count} PRs`
}

export interface RoastInput {
  stats: ProfileStats
  draftCount: number
  flags: DetectedFlag[]
  tier: Tier
  ranked: boolean
}

/** Picks the roast from the most specific evidence, quoting the profile's own numbers. */
export function pickRoast({ stats, draftCount, flags, tier, ranked }: RoastInput): string {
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

  if (has('typo-farmer')) {
    return stats.defaultTitleCount * 2 >= total
      ? `${stats.defaultTitleCount} of ${total} PRs have titles like "Update README.md". Bold career choice.`
      : `${stats.tinyOrDocsCount} of ${total} PRs are tiny or docs-only. Farming typo fixes across open source.`
  }

  if (has('self-merger')) {
    return `Merged ${prs(stats.selfMergedCount)} of their own, personally. Code review is for other people.`
  }

  if (has('ai-boilerplate')) {
    return `${stats.aiMarkerCount} of ${total} PR descriptions credit an AI tool. At least it's honest.`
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

  const options = TIER_ROASTS[tier.id] ?? ['No comment.']
  const seed = total * 31 + stats.verdictCount * 7 + stats.acceptedCount * 13
  return options[seed % options.length]
}
