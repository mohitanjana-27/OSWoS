import { Link } from 'react-router'

export default function NotFound() {
  return (
    <section className="flex flex-col items-center gap-4 py-24 text-center">
      <p className="font-mono text-7xl font-black text-shame">404</p>
      <p className="text-zinc-400">This page is as empty as an NPC's commit history.</p>
      <Link to="/" className="text-neon hover:underline">
        Go home
      </Link>
    </section>
  )
}
