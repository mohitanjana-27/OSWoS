import { Link, NavLink } from 'react-router'

const links = [
  { to: '/wall', label: 'Wall of Shame' },
  { to: '/tiers', label: 'Tiers' },
]

export default function Navbar() {
  return (
    <header className="border-b border-line">
      <nav className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
        <Link to="/" className="font-mono text-lg font-bold tracking-tight">
          <span className="text-shame">OS</span>WoS
        </Link>
        <ul className="flex gap-6 text-sm">
          {links.map((l) => (
            <li key={l.to}>
              <NavLink
                to={l.to}
                className={({ isActive }) =>
                  isActive ? 'text-neon' : 'text-zinc-400 transition hover:text-zinc-100'
                }
              >
                {l.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </header>
  )
}
