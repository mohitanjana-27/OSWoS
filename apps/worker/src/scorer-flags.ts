import { MIN_RANKED_VERDICTS, tierById, type ScoreFlag } from '@oswos/shared'
import type { ProfileStats } from './scorer-signals.js'

export interface DetectedFlag extends ScoreFlag {
  /** The highest score allowed while the flag applies, or null when the flag only picks the roast. */
  cap: number | null
}

function tierMax(id: string): number {
  const tier = tierById(id)
  if (!tier) throw new Error(`Unknown tier: ${id}`)
  return tier.max
}

// Caps sit at the top of the tier that describes the behavior.
const COMMIT_FARMER_MAX = tierMax('commit-farmer')
const SLOP_MASTER_MAX = tierMax('slop-master')

const TYPO_FARMER_MIN_PRS = 5
const TYPO_FARMER_SHARE = 0.6
const SELF_MERGER_MIN_PRS = 3
const SELF_MERGER_SHARE = 0.5
const AI_MARKER_MIN_PRS = 3
const AI_LOW_MERGE_RATE = 0.5
// Flags from Jev's answers. They pick the roast. Jev's whole effect on the score is limited separately.
const MAINTAINER_FLAGGED_MIN_PRS = 2
const PRACTICE_REPO_MIN_PRS = 3
const PRACTICE_REPO_SHARE = 0.5

/** Behavior patterns worth naming. Each needs enough PRs that one odd PR cannot trigger it. */
export function detectFlags(stats: ProfileStats): DetectedFlag[] {
  const flags: DetectedFlag[] = []
  const { prCount, spamBurst: burst } = stats

  // findSpamBurst applies the size, owner and merge-share thresholds.
  if (burst) {
    flags.push({
      id: 'spam-burst',
      reason: `${burst.count} PRs to repos of ${burst.owners} different owners within 48 hours, ${burst.merged} merged`,
      cap: SLOP_MASTER_MAX,
    })
  }

  if (prCount >= TYPO_FARMER_MIN_PRS && stats.tinyOrDocsCount / prCount >= TYPO_FARMER_SHARE) {
    flags.push({
      id: 'typo-farmer',
      reason: `${stats.tinyOrDocsCount} of ${prCount} PRs are tiny (under 10 lines) or only touch docs`,
      cap: COMMIT_FARMER_MAX,
    })
  }

  if (
    stats.selfMergedCount >= SELF_MERGER_MIN_PRS &&
    stats.selfMergedCount / stats.mergedCount >= SELF_MERGER_SHARE
  ) {
    // Self-merged PRs already leave the merge rate and reach, so this flag needs no cap.
    flags.push({
      id: 'self-merger',
      reason: `${stats.selfMergedCount} of ${stats.mergedCount} merged PRs were merged by the author`,
      cap: null,
    })
  }

  if (stats.aiBoilerplateCount >= AI_MARKER_MIN_PRS) {
    // Crediting an AI tool is fine on its own. It only caps the score when most PRs are not merged.
    const rejected = stats.verdictCount >= MIN_RANKED_VERDICTS && stats.mergeRate < AI_LOW_MERGE_RATE
    const what =
      stats.unsupportedClaimsCount > 0
        ? `${stats.aiBoilerplateCount} of ${prCount} PR descriptions credit an AI tool or claim changes the files don't show`
        : `${stats.aiBoilerplateCount} of ${prCount} PR descriptions credit an AI tool`
    flags.push({
      id: 'ai-boilerplate',
      reason: rejected ? `${what}, and most of the PRs were not merged` : what,
      cap: rejected ? SLOP_MASTER_MAX : null,
    })
  }

  if (stats.maintainerFlaggedCount >= MAINTAINER_FLAGGED_MIN_PRS) {
    flags.push({
      id: 'maintainer-flagged',
      reason: `Maintainers called ${stats.maintainerFlaggedCount} PRs spam, low-effort or AI-generated`,
      cap: null,
    })
  }

  if (
    stats.practiceRepoCount >= PRACTICE_REPO_MIN_PRS &&
    stats.practiceRepoCount / prCount >= PRACTICE_REPO_SHARE
  ) {
    flags.push({
      id: 'practice-repos',
      reason: `${stats.practiceRepoCount} of ${prCount} PRs went to practice repositories`,
      cap: null,
    })
  }

  return flags
}
