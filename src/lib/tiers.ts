import type { Tier } from '../types'

// Placeholder tiers. Edit freely; ranges must cover 0–100 without gaps.
export const TIERS: Tier[] = [
  {
    id: 'npc',
    name: 'NPC',
    min: 0,
    max: 20,
    color: '#71717a',
    description: 'Exists. Has a profile picture. That is the whole story.',
  },
  {
    id: 'tutorial-hell',
    name: 'Tutorial Hell Resident',
    min: 21,
    max: 40,
    color: '#f97316',
    description: 'Seventeen todo apps, zero of them finished.',
  },
  {
    id: 'slop-master',
    name: 'Professional Slop Master',
    min: 41,
    max: 60,
    color: '#ff3b5c',
    description: 'Ships fast, reads never. "Generated with AI" in every commit.',
  },
  {
    id: 'commit-farmer',
    name: 'Commit Farmer',
    min: 61,
    max: 80,
    color: '#eab308',
    description: 'A perfectly green contribution graph, mostly README typo fixes.',
  },
  {
    id: 'actual-dev',
    name: 'Actual Developer',
    min: 81,
    max: 100,
    color: '#b6ff3b',
    description: 'Real code, real users, real issues closed. Suspicious.',
  },
]

export function tierForScore(score: number): Tier {
  return TIERS.find((t) => score >= t.min && score <= t.max) ?? TIERS[0]
}
