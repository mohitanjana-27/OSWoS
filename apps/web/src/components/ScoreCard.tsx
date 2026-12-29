import {
  JUDGE_SCORE_LIMIT,
  MIN_RANKED_VERDICTS,
  SCORE_COMPONENTS,
  type JudgeSummary,
  type ScoreMetrics,
} from '@oswos/shared'
import { tierColor } from '../lib/tierArt'
import type { ScoreResult } from '../types'
import HeroFrame from './HeroFrame'
import TierBadge from './TierBadge'
import TierFrame from './TierFrame'

// Evidence links only ever point at GitHub pull requests.
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/

/** How Jev's answers changed the score, with the PRs behind each change. Only shown when they set the score. */
function JudgeNotes({ judge }: { judge: JudgeSummary }) {
  const change = judge.hybridScore - judge.rulesScore
  const limited = judge.unlimitedScore !== judge.hybridScore
  return (
    <div className="mt-4 border-t-2 border-moss pt-4 text-sm">
      <p>
        AI-checked by Jev ({judge.judgedPrs} of {judge.prCount} PRs).{' '}
        {change === 0
          ? `Rules alone gave the same score.`
          : `Rules alone gave ${judge.rulesScore}, so the check moved it by ${change > 0 ? '+' : ''}${change}${limited ? `, the most allowed (${JUDGE_SCORE_LIMIT} points)` : ''}.`}
      </p>
      {judge.evidence.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-zinc-300">
          {judge.evidence.map(({ signal, label, prs }) => (
            <li key={signal}>
              {label}
              {prs.some(({ url }) => url && PR_URL.test(url)) && ': '}
              {prs
                .filter(({ url }) => url && PR_URL.test(url))
                .map(({ url, title }, index) => (
                  <span key={url}>
                    {index > 0 && ', '}
                    <a
                      href={url ?? undefined}
                      target="_blank"
                      rel="noreferrer"
                      className="link-8 underline"
                      title={title}
                    >
                      #{url?.slice(url.lastIndexOf('/') + 1)}
                    </a>
                  </span>
                ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default function ScoreCard({
  result,
}: {
  result: ScoreResult & { metrics?: ScoreMetrics; ranked?: boolean }
}) {
  const { profile, score, tier, roast, metrics } = result
  // Demo results have no ranked field, so only an explicit false counts as unranked.
  const ranked = result.ranked !== false
  const cap = metrics?.cap
  const avatarUrl =
    profile.platform === 'github'
      ? `https://github.com/${encodeURIComponent(profile.username)}.png?size=240`
      : undefined

  return (
    <div className="flex w-full max-w-md flex-col items-center border-4 border-neon bg-black p-8 text-center">
      {ranked ? (
        <TierFrame tier={tier} avatarUrl={avatarUrl} avatarAlt={`@${profile.username} avatar`} />
      ) : (
        <HeroFrame className="w-48" />
      )}
      <p className="mt-4 text-sm uppercase">{profile.platform}</p>
      <h2 className="mt-2 font-pixel text-base leading-normal break-all">@{profile.username}</h2>

      {ranked ? (
        <>
          <div className="my-6 font-pixel text-6xl" style={{ color: tierColor(tier) }}>
            {score}
            <span className="text-lg text-zinc-400">/100</span>
          </div>

          <div className="mb-6 h-5 w-full border-4 border-white p-0.5">
            <div className="h-full" style={{ width: `${score}%`, backgroundColor: tierColor(tier) }} />
          </div>

          <TierBadge tier={tier} />
        </>
      ) : (
        <p className="my-6 font-pixel text-base leading-normal text-zinc-400 uppercase">Not enough data</p>
      )}
      <p className="mt-4 text-lg">“{roast}”</p>
      <p className="mt-2 text-sm text-zinc-400">
        {ranked
          ? tier.description
          : metrics?.prCount === 0
            ? 'No PRs to judge yet, so this profile is not ranked or shown on the Wall.'
            : `Fewer than ${MIN_RANKED_VERDICTS} of these PRs were merged by someone else, closed, or left open for a month, so this profile is not ranked or shown on the Wall.`}
      </p>

      {metrics && (
        <div className="mt-6 w-full border-t-4 border-moss pt-5 text-left">
          <div className="mb-4 flex justify-between text-sm">
            <span>{metrics.prCount} PRs</span>
            <span>{metrics.mergedCount} merged</span>
            <span>{metrics.uniqueRepos} repos</span>
          </div>
          {ranked && (
            <ul className="space-y-2.5">
              {SCORE_COMPONENTS.map(({ key, label, max }) => {
                const value = metrics.breakdown[key]
                const pct = Math.max(0, Math.min(100, (value / max) * 100))
                return (
                  <li key={key} className="space-y-1">
                    <div className="flex justify-between text-sm">
                      <span>{label}</span>
                      <span className="text-neon">
                        {value}/{max}
                      </span>
                    </div>
                    <div className="h-2 w-full bg-panel">
                      <div
                        className="h-full"
                        style={{ width: `${pct}%`, backgroundColor: tierColor(tier) }}
                      />
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {ranked && cap && (
            <p className="mt-4 text-sm text-shame">
              Capped at {cap.limit}
              {metrics.rawScore !== undefined && ` (from ${metrics.rawScore})`}: {cap.reason}.
            </p>
          )}
          {ranked &&
            (metrics.judge?.mode === 'on' ? (
              <JudgeNotes judge={metrics.judge} />
            ) : (
              <p className="mt-4 text-xs text-zinc-500">Scored by rules only.</p>
            ))}
        </div>
      )}
    </div>
  )
}
