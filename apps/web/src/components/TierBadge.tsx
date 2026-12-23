import type { Tier } from '../types'

export default function TierBadge({ tier }: { tier: Tier }) {
  return (
    <span
      className="inline-block rounded-full border px-3 py-1 font-mono text-xs font-semibold uppercase tracking-wide"
      style={{ color: tier.color, borderColor: tier.color }}
    >
      {tier.name}
    </span>
  )
}
