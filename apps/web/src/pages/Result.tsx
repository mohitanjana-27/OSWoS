import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import ScoreCard from '../components/ScoreCard'
import { getScore } from '../lib/score'
import type { Platform, ScoreResult } from '../types'

function isPlatform(p: string | undefined): p is Platform {
  return p === 'github' || p === 'linkedin'
}

export default function Result() {
  const { platform, username } = useParams()
  const [result, setResult] = useState<ScoreResult | null>(null)
  const valid = isPlatform(platform) && !!username
  // Ignore a stale result from a previous profile while the new one loads.
  const current =
    result && result.profile.platform === platform && result.profile.username === username ? result : null

  useEffect(() => {
    if (!isPlatform(platform) || !username) return
    let cancelled = false
    getScore({ platform, username }).then((r) => {
      if (!cancelled) setResult(r)
    })
    return () => {
      cancelled = true
    }
  }, [platform, username])

  return (
    <section className="flex flex-col items-center gap-8 py-16">
      {!valid ? (
        <p className="text-shame">Unknown platform. Only GitHub and LinkedIn are supported.</p>
      ) : current ? (
        <ScoreCard result={current} />
      ) : (
        <div className="flex flex-col items-center gap-4 py-16">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-line border-t-shame" />
          <p className="font-mono text-sm text-zinc-400">Judging @{username}…</p>
        </div>
      )}
      <Link to="/" className="text-sm text-zinc-500 hover:text-zinc-200">
        ← Judge someone else
      </Link>
    </section>
  )
}
