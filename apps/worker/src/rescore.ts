import pg from 'pg'
import { rescoreLatestScans } from './scan-processor.js'

// Recomputes outdated scores from stored PRs, without calling GitHub. Run it after changing the scoring rules.
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required')

const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const { outdated, updated } = await rescoreLatestScans(pool)
  console.log(`Re-scored ${updated} of ${outdated} outdated scores.`)
} finally {
  await pool.end()
}
