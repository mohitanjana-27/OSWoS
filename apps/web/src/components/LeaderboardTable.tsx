import { Link } from 'react-router'
import type { LeaderboardEntry } from '../types'
import TierBadge from './TierBadge'

export default function LeaderboardTable({ entries }: { entries: LeaderboardEntry[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-left text-sm">
        <thead className="bg-panel font-mono text-xs uppercase text-zinc-500">
          <tr>
            <th className="px-4 py-3">#</th>
            <th className="px-4 py-3">Profile</th>
            <th className="px-4 py-3">Score</th>
            <th className="px-4 py-3">Tier</th>
            <th className="hidden px-4 py-3 md:table-cell">Verdict</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={`${e.profile.platform}:${e.profile.username}`} className="border-t border-line">
              <td className="px-4 py-3 font-mono text-zinc-500">{e.rank}</td>
              <td className="px-4 py-3">
                <Link to={`/result/${e.profile.platform}/${e.profile.username}`} className="hover:text-neon">
                  @{e.profile.username}
                </Link>
                <span className="ml-2 font-mono text-xs text-zinc-600">{e.profile.platform}</span>
              </td>
              <td className="px-4 py-3 font-mono font-bold" style={{ color: e.tier.color }}>
                {e.score}
              </td>
              <td className="px-4 py-3">
                <TierBadge tier={e.tier} />
              </td>
              <td className="hidden px-4 py-3 text-zinc-400 md:table-cell">{e.roast}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
