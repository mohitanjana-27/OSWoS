import pg from 'pg'
import { loadJevSettings } from './jev-config.js'
import { rescoreLatestScans } from './scan-processor.js'

// Recomputes outdated scores from stored PRs and stored Jev answers, without calling GitHub or Jev.
// Run it after changing the scoring rules or JEV_MODE.
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required')
const settings = loadJevSettings()

const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const { outdated, updated } = await rescoreLatestScans(pool, settings)
  console.log(`Re-scored ${updated} of ${outdated} outdated scores (judge mode: ${settings.mode}).`)
} finally {
  await pool.end()
}
