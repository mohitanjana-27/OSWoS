import { useState, type CSSProperties } from 'react'

// Each sheet holds five poses: two side-on walking steps, two of standing with their
// back to you looking up, and one facing you.
type Sheet = { id: number; url: string }

// Keyed by file path, since the built URLs carry no readable name.
const SHEETS: Sheet[] = Object.entries(
  import.meta.glob<string>('../assets/pixel/visitor-*.png', {
    eager: true,
    import: 'default',
  }),
)
  .map(([path, url]) => ({ id: Number(/visitor-(\d+)\.png$/.exec(path)?.[1] ?? 0), url }))
  .sort((a, b) => a.id - b.id)
// The last four sheets wear the Point Blank shirt; one of them always turns up.
const CLUB = 4
const KID = 4
const CROWD = 6

const SLOTS = [
  { stop: 38, seconds: 26, delay: 0 },
  { stop: 58, seconds: 32, delay: -11, back: true },
  { stop: 46, seconds: 22, delay: -6 },
  { stop: 63, seconds: 36, delay: -20, back: true },
  { stop: 30, seconds: 30, delay: -15, back: true },
  { stop: 69, seconds: 24, delay: -3 },
]

function shuffled<T>(items: T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function pickCrowd(): Sheet[] {
  const club = shuffled(SHEETS.slice(-CLUB))
  const rest = shuffled([...SHEETS.slice(0, -CLUB), ...club.slice(1)])
  return shuffled([club[0], ...rest.slice(0, CROWD - 1)])
}

/**
 * Gallery visitors who stroll across, stop to look at the wall, then wander off.
 * A different handful turns up on each visit.
 * Place inside a positioned parent; they walk along its bottom edge unless a class moves them.
 */
export default function Visitors({ className = '' }: { className?: string }) {
  const [crowd] = useState(pickCrowd)
  return (
    <div aria-hidden className={`visitors ${className}`}>
      {crowd.map((sheet, i) => {
        const v = SLOTS[i]
        return (
          <span
            key={sheet.id}
            className={`visitor${v.back ? ' visitor-back' : ''}${sheet.id === KID ? ' visitor-small' : ''}`}
            style={
              {
                '--sheet': `url(${sheet.url})`,
                '--stop': `${v.stop}%`,
                '--d': `${v.seconds}s`,
                // One footfall every 0.4s; keep `seconds` even so both legs of the walk stay in step.
                '--n': v.seconds,
                '--delay': `${v.delay}s`,
              } as CSSProperties
            }
          >
            <span className="v-walk" />
            <span className="v-look" />
          </span>
        )
      })}
    </div>
  )
}
