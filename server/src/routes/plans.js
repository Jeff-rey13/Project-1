// Public, read-only plan routes. Validate, then act. Queries live in db/plans.js.
import { Hono } from 'hono'
import { stream } from 'hono/streaming'
import { validate, badRequest, notFound } from '../http/errors.js'
import { listQuery, facetsQuery, csvQuery, planIdParam, decodeCursor, encodeCursor } from '../schemas/plans.js'
import { listPlans, facets, getPlan, streamPlans, logEvent } from '../db/plans.js'
import { line } from '../csv.js'
import { svy21 } from '../svy21.js'

export const CSV_MAX_ROWS = 100_000
const CSV_HEADERS = ['Plan no.', 'Type', 'Town', 'Block', 'Street', 'Postal', 'Surveyed', 'Stage',
  'Format', 'Surveyor', 'Lat', 'Lon', 'SVY21 E', 'SVY21 N', 'Source']

export function planRoutes({ sql, csvLimit, logger }) {
  const r = new Hono()

  r.get('/plans', async c => {
    const f = validate(listQuery, c.req.query())
    const cursor = f.cursor ? decodeCursor(f.cursor, f.sort) : null
    if (f.cursor && !cursor) throw badRequest('The cursor is not valid for this sort.')
    const rows = await listPlans(sql, f, cursor)
    const more = rows.length > f.limit
    const items = more ? rows.slice(0, f.limit) : rows
    return c.json({ items, nextCursor: more ? encodeCursor(f.sort, items.at(-1)) : null })
  })

  r.get('/plans/facets', async c => {
    const f = validate(facetsQuery, c.req.query())
    return c.json(await facets(sql, f))
  })

  // Registered before /plans/:planId so "plans.csv" is never read as an id.
  r.get('/plans.csv', csvLimit, async c => {
    const f = validate(csvQuery, c.req.query())
    const filters = { ...f, bbox: f.bbox ? [f.bbox.w, f.bbox.s, f.bbox.e, f.bbox.n] : undefined }
    const date = new Date().toISOString().slice(0, 10)
    c.header('Content-Type', 'text/csv; charset=utf-8')
    c.header('Content-Disposition', `attachment; filename="plan-room_${date}.csv"`)
    c.header('Cache-Control', 'no-store')
    return stream(c, async s => {
      let rows = 0
      await s.write(line(CSV_HEADERS))
      for await (const batch of streamPlans(sql, f, CSV_MAX_ROWS)) {
        let chunk = ''
        for (const p of batch) {
          const [e, n] = svy21(p.lat, p.lon)
          chunk += line([p.plan_id, p.survey_type, p.town, p.block, p.street, p.postal, p.survey_date,
            p.status, p.file_format, p.surveyor, p.lat, p.lon, e.toFixed(2), n.toFixed(2), p.source])
        }
        rows += batch.length
        await s.write(chunk)
        if (s.aborted) break
      }
      logEvent(sql, { action: 'export.csv', actorId: c.get('user')?.id ?? null, detail: { rows, filters } })
        .catch(err => logger.warn({ err: { message: err.message } }, 'could not record export event'))
    })
  })

  r.get('/plans/:planId', async c => {
    const { planId } = validate(planIdParam, c.req.param())
    const plan = await getPlan(sql, planId)
    if (!plan) throw notFound('No plan with that number.')
    return c.json(plan)
  })

  return r
}
