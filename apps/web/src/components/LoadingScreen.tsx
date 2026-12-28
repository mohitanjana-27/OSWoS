import { useLayoutEffect, useRef, type ReactNode } from 'react'
import GalleryWall from './GalleryWall'
import Visitors from './Visitors'

/**
 * A dark gallery, its wall crowded with frames. A spotlight sweeps around and settles on the
 * frame of the profile being searched, when `username` is given. Visitors wander through the beam.
 * `fullscreen` covers the page; otherwise it fills its parent's width.
 */
export default function LoadingScreen({
  label,
  username,
  fullscreen = false,
  children,
}: {
  label: string
  username?: string
  fullscreen?: boolean
  children?: ReactNode
}) {
  const room = useRef<HTMLDivElement>(null)
  const target = useRef<HTMLLIElement>(null)

  // Tell the spotlight where the searched profile's frame hangs.
  useLayoutEffect(() => {
    const el = room.current
    if (!el) return

    const aim = () => {
      const frame = target.current
      const box = el.getBoundingClientRect()
      const hit = frame?.getBoundingClientRect()
      const x = hit ? hit.left + hit.width / 2 - box.left : -1
      const y = hit ? hit.top + hit.height * 0.45 - box.top : -1
      if (x < 0 || y < 0 || x > box.width || y > box.height) {
        el.style.removeProperty('--tx')
        el.style.removeProperty('--ty')
      } else {
        el.style.setProperty('--tx', `${x}px`)
        el.style.setProperty('--ty', `${y}px`)
      }
    }

    aim()
    const observer = new ResizeObserver(aim)
    observer.observe(el)
    return () => observer.disconnect()
  }, [username])

  return (
    <div
      ref={room}
      className={`spot ${fullscreen ? 'fixed inset-0 z-50' : 'relative h-[70vh] min-h-96 w-full'}`}
    >
      <div className="spot-stage absolute inset-0 isolate">
        <GalleryWall username={username} targetRef={target} />
        <Visitors className="z-[2]" />
      </div>
      <div aria-hidden className="spot-light" />
      <div className="absolute inset-x-0 bottom-[150px] z-10 flex flex-col items-center gap-4 px-4 text-center">
        <p role="status" className="bg-black px-3 py-2 font-pixel text-[12px] leading-relaxed">
          {label}
        </p>
        {children}
      </div>
    </div>
  )
}
