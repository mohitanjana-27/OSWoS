import type { ScoreResult } from '../types'
import TierBadge from './TierBadge'

export default function ScoreCard({ result }: { result: ScoreResult }) {
  const { profile, score, tier, roast } = result
  return (
    <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-8 text-center">
      <p className="font-mono text-xs uppercase tracking-widest text-zinc-500">{profile.platform}</p>
      <h2 className="mt-1 text-2xl font-bold">@{profile.username}</h2>

      <div className="my-6 font-mono text-7xl font-black" style={{ color: tier.color }}>
        {score}
        <span className="text-2xl text-zinc-600">/100</span>
      </div>

      <div className="mx-auto mb-6 h-2 w-full overflow-hidden rounded-full bg-line">
        <div className="h-full rounded-full" style={{ width: `${score}%`, backgroundColor: tier.color }} />
      </div>

      <TierBadge tier={tier} />
      <p className="mt-4 text-zinc-300 italic">“{roast}”</p>
      <p className="mt-2 text-sm text-zinc-500">{tier.description}</p>
    </div>
  )
}
