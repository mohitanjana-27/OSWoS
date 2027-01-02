import { MIN_RANKED_VERDICTS, type LeaderboardResponse } from '@oswos/shared'
import { useEffect, useState } from 'react'
import LeaderboardTable from '../components/LeaderboardTable'

type LeaderboardState = { status: 'loading' | 'error' } | { status: 'ready'; data: LeaderboardResponse }

export default function WallOfShame() {
  const [state, setState] = useState<LeaderboardState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    async function loadLeaderboard() {
      try {
        const response = await fetch('/api/wall', { signal: controller.signal })
        if (!response.ok) throw new Error(`Leaderboard request failed (${response.status})`)

        const data = (await response.json()) as LeaderboardResponse
        if (!Array.isArray(data?.entries) || !Array.isArray(data.provisional)) {
          throw new Error('Invalid leaderboard response')
        }
        if (!controller.signal.aborted) setState({ status: 'ready', data })
      } catch {
        if (!controller.signal.aborted) setState({ status: 'error' })
      }
    }

    void loadLeaderboard()
    return () => controller.abort()
  }, [attempt])

  function retry() {
    setState({ status: 'loading' })
    setAttempt((previous) => previous + 1)
  }

  return (
    <section className="mx-auto w-full max-w-5xl px-4 py-16">
      <h1 className="font-pixel text-2xl leading-normal sm:text-3xl">
        The <span className="text-neon">Wall</span>
      </h1>
      <p className="mt-4 mb-10 text-lg">Lowest scores first.</p>
      {state.status === 'loading' && (
        <p role="status" className="blink text-sm">
          Loading leaderboard…
        </p>
      )}
      {state.status === 'error' && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-shame">
            Could not load the leaderboard.
          </p>
          <button type="button" onClick={retry} className="btn-8 btn-8-sm btn-8-ghost">
            Try again
          </button>
        </div>
      )}
      {state.status === 'ready' &&
        (state.data.entries.length > 0 || state.data.provisional.length > 0 ? (
          <>
            {state.data.entries.length > 0 && <LeaderboardTable entries={state.data.entries} />}
            {state.data.provisional.length > 0 && (
              <section className="mt-10" aria-labelledby="provisional-heading">
                <h2 id="provisional-heading" className="font-pixel text-lg leading-normal">
                  Provisional
                </h2>
                <p className="mt-3 mb-5 text-sm text-zinc-400">
                  These profiles have eligible PRs and need {MIN_RANKED_VERDICTS} PR verdicts to earn a rank.
                </p>
                <LeaderboardTable entries={state.data.provisional} provisional />
              </section>
            )}
          </>
        ) : (
          <p role="status" className="text-sm">
            No scanned profiles yet
          </p>
        ))}
    </section>
  )
}
