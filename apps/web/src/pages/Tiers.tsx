import TierBadge from '../components/TierBadge'
import { TIERS } from '../lib/tiers'

export default function Tiers() {
  return (
    <section className="py-12">
      <h1 className="text-3xl font-black">Tiers</h1>
      <p className="mt-2 mb-8 text-zinc-400">Every profile lands in exactly one of these.</p>
      <ul className="grid gap-4 sm:grid-cols-2">
        {TIERS.map((t) => (
          <li key={t.id} className="rounded-xl border border-line bg-panel p-5">
            <div className="flex items-center justify-between">
              <TierBadge tier={t} />
              <span className="font-mono text-sm text-zinc-500">
                {t.min}–{t.max}
              </span>
            </div>
            <p className="mt-3 text-zinc-300">{t.description}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}
