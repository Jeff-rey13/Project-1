// Loads the real plans from a pg_dump of the old Supabase table:
//
//   pg_dump --data-only -t public.survey_plans "<supabase connection>" > server/db/data/survey_plans.sql
//   npm run db:load-dump -w server
//
// Only the COPY block is read; nothing else in the file is executed. Rows are
// streamed into survey_plans, then the identity sequence is moved past them.
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { loadConfig, dbOptions } from '../src/config.js'

const ALLOWED = new Set(['id', 'plan_id', 'survey_type', 'town', 'block', 'survey_date', 'status',
  'surveyor', 'file_format', 'lat', 'lon', 'street', 'postal', 'source'])

const file = process.argv[2] || fileURLToPath(new URL('./data/survey_plans.sql', import.meta.url))
const cfg = loadConfig(['owner'])
const sql = postgres(cfg.DATABASE_OWNER_URL, dbOptions(cfg, { max: 1 }))

try {
  const it = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })[Symbol.asyncIterator]()
  let cols = null
  for (let r = await it.next(); !r.done; r = await it.next()) {
    const m = /^COPY public\.survey_plans \(([^)]+)\) FROM stdin;$/.exec(r.value)
    if (m) { cols = m[1].split(',').map(c => c.trim()); break }
  }
  if (!cols) throw new Error('No COPY block for public.survey_plans found in the dump.')
  const bad = cols.filter(c => !ALLOWED.has(c))
  if (bad.length) throw new Error(`Unexpected columns in dump: ${bad.join(', ')}`)

  let n = 0
  async function* rows() {
    for (let r = await it.next(); !r.done && r.value !== '\\.'; r = await it.next()) { n++; yield r.value + '\n' }
  }
  await sql.begin(async tx => {
    await pipeline(Readable.from(rows()), await tx`copy survey_plans (${tx(cols)}) from stdin`.writable())
    await tx`select setval(pg_get_serial_sequence('survey_plans', 'id'), coalesce((select max(id) from survey_plans), 1))`
  })
  const bySource = await sql`select source, count(*)::int as n from survey_plans group by source order by source`
  console.log(`loaded ${n} rows`, Object.fromEntries(bySource.map(r => [r.source, r.n])))
} finally {
  await sql.end()
}
