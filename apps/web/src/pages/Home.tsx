import { Link } from 'react-router'
import ProfileInput from '../components/ProfileInput'

export default function Home() {
  return (
    <section className="flex flex-col items-center gap-8 py-24 text-center">
      <p className="font-mono text-xs uppercase tracking-[0.3em] text-neon">Open Source Wall of Shame</p>
      <h1 className="max-w-3xl text-5xl font-black leading-tight sm:text-6xl">
        Are you an <span className="text-neon">Actual Developer</span> or a{' '}
        <span className="text-shame">Professional Slop Master</span>?
      </h1>
      <p className="max-w-xl text-zinc-400">
        Drop a GitHub or LinkedIn profile. We'll score it 0–100 and assign a rank. No appeals.
      </p>
      <ProfileInput />
      <Link
        to="/wall"
        className="text-sm text-zinc-500 underline-offset-4 hover:text-zinc-200 hover:underline"
      >
        or browse the Wall of Shame →
      </Link>
    </section>
  )
}
