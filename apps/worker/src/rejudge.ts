import pg from 'pg'
import { createJevClient } from './jev-client.js'
import { loadJevSettings } from './jev-config.js'
import { rejudgeLatestScans } from './scan-processor.js'

// Asks Jev about stored PRs that lack current answers, within the daily budget, and recomputes their scores.
// Run it after changing the Jev questions or model, or to fill in PRs a scan could not judge.
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required')
const settings = loadJevSettings()
if (settings.mode === 'off') throw new Error('Set JEV_MODE to shadow or on before re-judging')
if (!settings.apiKey) throw new Error('PERPLEXITY_API_KEY is required to re-judge')

const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const client = createJevClient({
    apiKey: settings.apiKey,
    model: settings.model,
    baseUrl: settings.baseUrl,
  })
  const result = await rejudgeLatestScans(pool, settings, client)
  console.log(
    `Judged ${result.judged} PRs (${result.failed} failed, ${result.skipped} skipped for budget or time) ` +
      `and updated ${result.updated} of ${result.profiles} scores.`,
  )
} finally {
  await pool.end()
}
