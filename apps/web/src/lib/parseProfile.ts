import type { Profile } from '../types'

export type ParseResult = { ok: true; profile: Profile } | { ok: false; error: string }

const GITHUB_RE = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/?(?:[?#].*)?$/i
const LINKEDIN_RE =
  /^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([A-Za-z0-9_-]{3,100})\/?(?:[?#].*)?$/i

export function parseProfile(input: string): ParseResult {
  const value = input.trim()
  if (!value) return { ok: false, error: 'Paste a GitHub or LinkedIn profile URL.' }

  const gh = value.match(GITHUB_RE)
  if (gh) return { ok: true, profile: { platform: 'github', username: gh[1] } }

  const li = value.match(LINKEDIN_RE)
  if (li) return { ok: true, profile: { platform: 'linkedin', username: li[1] } }

  return {
    ok: false,
    error: 'That is not a GitHub (github.com/user) or LinkedIn (linkedin.com/in/user) profile URL.',
  }
}
