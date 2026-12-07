// Loads the synthetic seed into a local database. Refuses to run in production.
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { loadConfig, dbOptions } from '../src/config.js'

const cfg = loadConfig(['owner'])
if (cfg.isProd) throw new Error('The synthetic seed is for local development only.')
const sql = postgres(cfg.DATABASE_OWNER_URL, dbOptions(cfg, { max: 1 }))
try {
  await sql.file(fileURLToPath(new URL('./seed/synthetic.sql', import.meta.url)))
  const [{ count }] = await sql`select count(*)::int as count from survey_plans`
  console.log(`survey_plans now holds ${count} rows`)
} finally {
  await sql.end()
}
