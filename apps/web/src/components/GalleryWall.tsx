import type { LeaderboardEntry, LeaderboardResponse } from '@oswos/shared'
import { useEffect, useMemo, useState, type CSSProperties, type Ref } from 'react'
import { TIERS } from '../lib/tiers'
import type { Tier } from '../types'
import HeroFrame from './HeroFrame'
import TierFrame from './TierFrame'

const FRAME_COUNT = 60

type Hanging = { tier?: Tier; username?: string; drop: number; searched?: boolean }

function randomFrom(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

export default function GalleryWall({
  username,
  targetRef,
}: {
  username?: string
  targetRef?: Ref<HTMLLIElement>
}) {
  const [seed] = useState(() => Math.floor(Math.random() * 4294967296))
  const [entries, setEntries] = useState<LeaderboardEntry[]>([])

  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/wall?limit=${FRAME_COUNT}`, { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<LeaderboardResponse>) : null))
      .then((data) => {
        if (Array.isArray(data?.entries)) setEntries(data.entries)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  const frames = useMemo(() => {
    const random = randomFrom(seed)
    const hung: Hanging[] = entries
      .filter(
        (entry) =>
          entry.profile.platform === 'github' &&
          entry.profile.username.toLowerCase() !== username?.toLowerCase(),
      )
      .slice(0, FRAME_COUNT - (username ? 1 : 0))
      .map((entry) => ({ tier: entry.tier, username: entry.profile.username, drop: 0 }))
    while (hung.length < FRAME_COUNT - (username ? 1 : 0)) {
      hung.push({ tier: TIERS[Math.floor(random() * TIERS.length)], drop: 0 })
    }

    for (let i = hung.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[hung[i], hung[j]] = [hung[j], hung[i]]
    }
    for (const frame of hung) frame.drop = (Math.floor(random() * 5) - 2) * 4

    if (username) {
      const slot = Math.floor(FRAME_COUNT / 2) - 3 + Math.floor(random() * 7)
      hung.splice(slot, 0, { username, drop: 0, searched: true })
    }
    return hung
  }, [entries, seed, username])

  return (
    <ul
      aria-hidden
      className="absolute inset-0 flex flex-wrap content-center justify-center gap-x-3 gap-y-2 overflow-hidden p-3 md:gap-x-5 md:gap-y-4"
    >
      {frames.map((frame, i) => (
        <li
          key={i}
          ref={frame.searched ? targetRef : undefined}
          className="flex w-[60px] flex-col items-center md:w-[120px]"
          style={{ '--i': i % 6, transform: `translateY(${frame.drop}px)` } as CSSProperties}
        >
          {frame.tier ? (
            <TierFrame
              tier={frame.tier}
              className="w-full"
              avatarUrl={
                frame.username
                  ? `https://github.com/${encodeURIComponent(frame.username)}.png?size=120`
                  : undefined
              }
            />
          ) : (
            <HeroFrame className="w-full" />
          )}
          <span
            className={`h-4 w-full truncate text-center text-[13px] leading-4 md:text-[16px] ${frame.searched ? 'text-neon' : ''}`}
          >
            {frame.username ? `@${frame.username}` : ''}
          </span>
        </li>
      ))}
    </ul>
  )
}
