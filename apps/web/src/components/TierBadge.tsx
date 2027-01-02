import { tierColor } from '../lib/tierArt'
import type { Tier } from '../types'

export default function TierBadge({ tier, color = tierColor(tier) }: { tier: Tier; color?: string }) {
  return (
    <span
      className="inline-block border-2 px-3 py-2 font-pixel text-[10px] leading-normal uppercase"
      style={{ color, borderColor: color }}
    >
      {tier.name}
    </span>
  )
}
