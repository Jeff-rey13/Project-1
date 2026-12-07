// Import jobs: stage (validate into staging, write an error report), merge
// (upsert staging into survey_plans in batches) and undo.
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { stat, unlink } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { planRow, reasonFor } from '../schemas/imports.js'
import { SG } from '../schemas/plans.js'
import { parseRows, FileError } from './parse.js'
import { GeocodeError } from './geocode.js'
import { cell } from '../csv.js'

export const BATCH = 10_000
const MAX_REPORT_LINES = 100_000
const STAGING_COLS = ['import_id', 'line_no', 'plan_id', 'survey_type', 'town', 'block', 'survey_date',
  'status', 'surveyor', 'file_format', 'lat', 'lon', 'street', 'postal']

// COPY text format: escape backslash, tab, newline and carriage return; \N is null.
const copyValue = v => (v === undefined || v === null ? '\\N'
  : String(v).replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r'))

const setStatus = (sql, id, fields) => sql`update imports set ${sql(fields)}, updated_at = now() where id = ${id}`
const event = (sql, action, imp, detail = {}) => sql`insert into plan_events (action, actor_id, import_id, detail)
  values (${action}, ${imp.created_by}, ${imp.id}, ${sql.json(detail)})`

async function loadImport(sql, id) {
  const [imp] = await sql`select * from imports where id = ${id}`
  if (!imp) throw new Error('import not found')
  return imp
}

export async function stageImport({ sql, storage, geocode, threshold, logger }, importId) {
  const imp = await loadImport(sql, importId)
  if (imp.status !== 'uploaded') return
  await setStatus(sql, imp.id, { status: 'staging' })
  await sql`delete from import_staging where import_id = ${imp.id}`

  const reportPath = join(tmpdir(), `plan-room-report-${randomUUID()}.csv`)
  const report = createWriteStream(reportPath)
  report.write('line,reason\n')
  const counts = { total: 0, valid: 0, rejected: 0 }
  const reject = (lineNo, reason) => {
    counts.rejected++
    if (counts.rejected <= MAX_REPORT_LINES) report.write(`${lineNo},${cell(reason)}\n`)
  }

  const hash = createHash('sha256')
  const source = (await storage.read(imp.object_key)).pipe(new Transform({
    transform(chunk, _, done) { hash.update(chunk); done(null, chunk) },
  }))

  async function* copyLines() {
    for await (const item of parseRows(imp.format, source)) {
      counts.total++
      if (item.error) { reject(item.lineNo, item.error); continue }
      const r = planRow.safeParse(item.record)
      if (!r.success) { reject(item.lineNo, reasonFor(r.error)); continue }
      const row = r.data
      if (row.lat === undefined) {
        try {
          const g = await geocode(row)
          if (!g.found) { reject(item.lineNo, 'address not found by OneMap'); continue }
          if (g.lat < SG.latMin || g.lat > SG.latMax || g.lon < SG.lonMin || g.lon > SG.lonMax) {
            reject(item.lineNo, 'geocoded location is outside Singapore'); continue
          }
          row.lat = g.lat; row.lon = g.lon; row.postal ??= g.postal ?? undefined
        } catch (err) {
          if (!(err instanceof GeocodeError)) throw err
          reject(item.lineNo, `geocoding failed, not a miss: ${err.message}`); continue
        }
      }
      counts.valid++
      const values = { ...row, import_id: imp.id, line_no: item.lineNo }
      yield STAGING_COLS.map(c => copyValue(values[c])).join('\t') + '\n'
    }
  }

  try {
    await pipeline(Readable.from(copyLines()), await sql`copy import_staging (${sql(STAGING_COLS)}) from stdin`.writable())
  } catch (err) {
    report.destroy()
    await unlink(reportPath).catch(() => {})
    await sql`delete from import_staging where import_id = ${imp.id}`
    const message = err instanceof FileError ? err.message : 'The file could not be processed.'
    if (!(err instanceof FileError)) logger.error({ importId: imp.id, err: { message: err.message } }, 'stage failed')
    await setStatus(sql, imp.id, { status: 'failed', error_message: message })
    await event(sql, 'import.failed', imp, { message })
    return
  }
  await new Promise(res => report.end(res))

  const reportKey = `imports/${imp.id}/errors-${randomUUID()}.csv`
  if (counts.rejected) {
    const { size } = await stat(reportPath)
    await storage.put(reportKey, createReadStream(reportPath), size, 'text/csv')
  }
  await unlink(reportPath).catch(() => {})

  const sha256 = hash.digest('hex')
  const [dupe] = await sql`select id from imports where sha256 = ${sha256} and status = 'merged' and id <> ${imp.id} limit 1`
  let status = 'staged', message = null
  if (dupe) { status = 'duplicate'; message = 'This exact file was already imported.' }
  else if (counts.total === 0) { status = 'failed'; message = 'The file has no rows.' }
  else if (counts.rejected / counts.total > threshold) {
    status = 'rejected'
    message = `${counts.rejected} of ${counts.total} rows were rejected, above the ${Math.round(threshold * 100)}% limit.`
  }
  if (status !== 'staged') await sql`delete from import_staging where import_id = ${imp.id}`

  await setStatus(sql, imp.id, {
    status, sha256, error_message: message, total_rows: counts.total, valid_rows: counts.valid,
    rejected_rows: counts.rejected, error_report_key: counts.rejected ? reportKey : null,
  })
  await event(sql, status === 'staged' ? 'import.staged' : 'import.failed', imp, { ...counts, status })
}

export async function mergeImport({ sql }, importId) {
  const imp = await loadImport(sql, importId)
  if (imp.status !== 'merging') return
  let last = 0, merged = 0
  for (;;) {
    // 10,000 staged rows per transaction. Within a batch, the last line
    // for a plan_id wins, as it would if the rows were applied in order.
    const n = await sql.begin(async tx => {
      const [bound] = await tx`select max(id) as hi, count(*)::int as n from (
        select id from import_staging where import_id = ${imp.id} and id > ${last} order by id limit ${BATCH}) b`
      if (!bound.n) return 0
      const res = await tx`
        insert into survey_plans (plan_id, survey_type, town, block, survey_date, status, surveyor,
                                  file_format, lat, lon, street, postal, source, import_id)
        select distinct on (plan_id) plan_id, survey_type, town, block, survey_date, status, surveyor,
               file_format, lat, lon, street, postal, 'import', import_id
        from import_staging
        where import_id = ${imp.id} and id > ${last} and id <= ${bound.hi}
        order by plan_id, id desc
        on conflict (plan_id) do update set
          survey_type = excluded.survey_type, town = excluded.town, block = excluded.block,
          survey_date = excluded.survey_date, status = excluded.status, surveyor = excluded.surveyor,
          file_format = excluded.file_format, lat = excluded.lat, lon = excluded.lon,
          street = excluded.street, postal = excluded.postal, source = 'import',
          import_id = excluded.import_id, updated_at = now()`
      await tx`delete from import_staging where import_id = ${imp.id} and id > ${last} and id <= ${bound.hi}`
      await tx`update imports set merged_rows = merged_rows + ${res.count}, updated_at = now() where id = ${imp.id}`
      last = Number(bound.hi)
      merged += res.count
      return bound.n
    })
    if (!n) break
  }
  await setStatus(sql, imp.id, { status: 'merged' })
  await event(sql, 'import.merged', imp, { rows: merged })
}

export async function undoImport({ sql }, importId) {
  const imp = await loadImport(sql, importId)
  if (imp.status !== 'undoing') return
  let removed = 0
  for (;;) {
    const res = await sql.begin(tx => tx`delete from survey_plans where id in (
      select id from survey_plans where import_id = ${imp.id} limit ${BATCH})`)
    removed += res.count
    if (res.count < BATCH) break
  }
  for (;;) {
    const res = await sql`delete from import_staging where id in (
      select id from import_staging where import_id = ${imp.id} limit ${BATCH})`
    if (res.count < BATCH) break
  }
  await setStatus(sql, imp.id, { status: 'undone' })
  await event(sql, 'import.undone', imp, { rows: removed })
}
