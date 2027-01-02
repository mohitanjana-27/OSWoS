import type { CSSProperties } from 'react'

export default function Sprite({
  src,
  label,
  className = '',
  style,
}: {
  src: string
  label?: string
  className?: string
  style?: CSSProperties
}) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`sprite ${className}`}
      style={{ backgroundImage: `url(${src})`, ...style }}
    />
  )
}
