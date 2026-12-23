import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { parseProfile } from '../lib/parseProfile'

export default function ProfileInput() {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const navigate = useNavigate()

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const result = parseProfile(value)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setError(null)
    const { platform, username } = result.profile
    navigate(`/result/${platform}/${encodeURIComponent(username)}`)
  }

  return (
    <form onSubmit={onSubmit} className="w-full max-w-xl">
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="https://github.com/username or linkedin.com/in/username"
          aria-label="Profile URL"
          aria-invalid={error ? true : undefined}
          className="flex-1 rounded-lg border border-line bg-panel px-4 py-3 font-mono text-sm outline-none placeholder:text-zinc-600 focus:border-neon"
        />
        <button
          type="submit"
          className="rounded-lg bg-shame px-6 py-3 font-semibold text-white transition hover:brightness-110"
        >
          Judge me
        </button>
      </div>
      {error && <p className="mt-2 text-left text-sm text-shame">{error}</p>}
    </form>
  )
}
