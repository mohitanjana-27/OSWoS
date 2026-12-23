import LeaderboardTable from '../components/LeaderboardTable'
import { MOCK_LEADERBOARD } from '../data/mockLeaderboard'

export default function WallOfShame() {
  return (
    <section className="py-12">
      <h1 className="text-3xl font-black">
        The <span className="text-shame">Wall</span>
      </h1>
      <p className="mt-2 mb-8 text-zinc-400">Lowest scores first. Sample data for now.</p>
      <LeaderboardTable entries={MOCK_LEADERBOARD} />
    </section>
  )
}
