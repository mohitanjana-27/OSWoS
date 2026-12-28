import type { ReactNode } from 'react'
import GalleryWall from './GalleryWall'
import HeroFrame from './HeroFrame'
import Visitors from './Visitors'

/**
 * A dark gallery, its wall crowded with frames, where a spotlight sweeps around until it
 * finds the one in the middle. Visitors wander through the beam.
 * `fullscreen` covers the page; otherwise it fills its parent's width.
 */
export default function LoadingScreen({
  label,
  fullscreen = false,
  children,
}: {
  label: string
  fullscreen?: boolean
  children?: ReactNode
}) {
  return (
    <div className={`spot ${fullscreen ? 'fixed inset-0 z-50' : 'relative h-[70vh] min-h-96 w-full'}`}>
      <div className="spot-stage absolute inset-0 isolate flex items-center justify-center">
        <GalleryWall />
        <div className="relative z-[1] bg-black p-3 md:p-5">
          <HeroFrame className="w-[min(220px,34cqw)]" />
        </div>
        <Visitors className="z-[2]" />
      </div>
      <div aria-hidden className="spot-light" />
      <div className="absolute inset-x-0 bottom-[110px] z-10 flex flex-col items-center gap-4 px-4 text-center">
        <p role="status" className="bg-black px-3 py-2 font-pixel text-[12px] leading-relaxed">
          {label}
        </p>
        {children}
      </div>
    </div>
  )
}
