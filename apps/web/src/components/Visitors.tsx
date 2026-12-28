import type { CSSProperties } from 'react'
import visitor1 from '../assets/pixel/visitor-1.png'
import visitor2 from '../assets/pixel/visitor-2.png'
import visitor3 from '../assets/pixel/visitor-3.png'
import visitor4 from '../assets/pixel/visitor-4.png'

// Each sheet holds four poses: two walking steps, then two of standing and looking up.
const VISITORS = [
  { sheet: visitor1, stop: 38, seconds: 26, delay: 0 },
  { sheet: visitor2, stop: 58, seconds: 31, delay: -11, back: true },
  { sheet: visitor3, stop: 46, seconds: 22, delay: -6, small: true },
  { sheet: visitor4, stop: 63, seconds: 35, delay: -20, back: true },
]

/**
 * Gallery visitors who stroll across, stop to look at the wall, then wander off.
 * Place inside a positioned parent; they walk along its bottom edge unless a class moves them.
 */
export default function Visitors({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden className={`visitors ${className}`}>
      {VISITORS.map((v, i) => (
        <span
          key={i}
          className={`visitor${v.back ? ' visitor-back' : ''}${v.small ? ' visitor-small' : ''}`}
          style={
            {
              '--sheet': `url(${v.sheet})`,
              '--stop': `${v.stop}%`,
              '--d': `${v.seconds}s`,
              '--delay': `${v.delay}s`,
            } as CSSProperties
          }
        >
          <span className="v-walk" />
          <span className="v-look" />
        </span>
      ))}
    </div>
  )
}
