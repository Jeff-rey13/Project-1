// Loads the real plans from a pg_dump of the old Supabase table:
//
//   pg_dump --data-only -t public.survey_plans "<supabase connection>" > server/db/data/survey_plans.sql
//   npm run db:load-dump -w server
//
// Only the COPY block is read; nothing else in the file is executed. Rows are
// streamed into a temporary table, then upserted into survey_plans by plan_id.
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
  // Rows land in a temporary table first, so ids from the old database never
  // collide with rows already here. They are then upserted on plan_id, which
  // makes the load safe to re-run. All constraint checks happen in the insert.
  let upserted = 0
  await sql.begin(async tx => {
    await tx`create temp table load_plans (
      id bigint, plan_id text, survey_type text, town text, block text, survey_date date, status text,
      surveyor text, file_format text, lat double precision, lon double precision,
      street text, postal text, source text) on commit drop`
    await pipeline(Readable.from(rows()), await tx`copy load_plans (${tx(cols)}) from stdin`.writable())
    const res = await tx`
      insert into survey_plans (plan_id, survey_type, town, block, survey_date, status, surveyor,
                                file_format, lat, lon, street, postal, source)
      select plan_id, survey_type, town, block, survey_date, status, surveyor,
             file_format, lat, lon, street, postal, coalesce(source, 'synthetic')
      from load_plans
      on conflict (plan_id) do update set
        survey_type = excluded.survey_type, town = excluded.town, block = excluded.block,
        survey_date = excluded.survey_date, status = excluded.status, surveyor = excluded.surveyor,
        file_format = excluded.file_format, lat = excluded.lat, lon = excluded.lon,
        street = excluded.street, postal = excluded.postal, source = excluded.source, updated_at = now()`
    upserted = res.count
  })
  const bySource = await sql`select source, count(*)::int as n from survey_plans group by source order by source`
  console.log(`read ${n} rows, inserted or updated ${upserted}`, Object.fromEntries(bySource.map(r => [r.source, r.n])))
} finally {
  await sql.end()
}
