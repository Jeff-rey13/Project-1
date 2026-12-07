// Query schemas for the public plan endpoints. Unknown keys are rejected.
import { z } from 'zod'

export const SURVEY_TYPES = ['Engineering Topo', '3D LiDAR Interior', 'Recess Area']
export const STAGES = ['Requested', 'Fieldwork', 'Processing', 'QC', 'Approved']
export const FILE_FORMATS = ['DWG', 'LAS', 'PDF']
export const SG = { latMin: 1.15, latMax: 1.48, lonMin: 103.6, lonMax: 104.1 }
export const SORTS = ['survey_date.desc', 'survey_date.asc', 'plan_id.asc', 'plan_id.desc']
export const PAGE_MAX = 200

// Same rule as the original fetchPlans(): keep letters, digits, spaces and
// hyphens, trim, cap at 50 characters.
export const cleanSearch = s => s.replace(/[^A-Za-z0-9 \-]/g, '').trim().slice(0, 50)

const list = (values, max) => z.string().max(400)
  .transform(s => [...new Set(s.split(',').map(v => v.trim()).filter(Boolean))])
  .pipe(z.array(z.enum(values)).max(max))

const townList = z.string().max(1200)
  .transform(s => [...new Set(s.split(',').map(v => v.trim()).filter(Boolean))])
  .pipe(z.array(z.string().regex(/^[A-Za-z' -]{1,60}$/)).max(40))

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => {
  const d = new Date(s + 'T00:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}, 'must be a real date')

const bbox = z.string().max(100).transform((s, ctx) => {
  const parts = s.split(',').map(Number)
  if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) {
    ctx.addIssue({ code: 'custom', message: 'bbox must be west,south,east,north' })
    return z.NEVER
  }
  const [w, s2, e, n] = parts
  if (!(s2 < n && w < e)) {
    ctx.addIssue({ code: 'custom', message: 'bbox needs south < north and west < east' })
    return z.NEVER
  }
  return { w, s: s2, e, n }
})

const filterShape = {
  types: list(SURVEY_TYPES, SURVEY_TYPES.length).default(''),
  stages: list(STAGES, STAGES.length).default(''),
  towns: townList.default(''),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().max(200).transform(cleanSearch).default(''),
  bbox: bbox.optional(),
}

const checkRange = (f, ctx) => {
  if (f.from && f.to && f.from > f.to) ctx.addIssue({ code: 'custom', path: ['from'], message: 'from must not be after to' })
}

export const facetsQuery = z.object(filterShape).strict().superRefine(checkRange)
export const csvQuery = z.object({ ...filterShape, sort: z.enum(SORTS).default('survey_date.desc') })
  .strict().superRefine(checkRange)
export const listQuery = z.object({
  ...filterShape,
  sort: z.enum(SORTS).default('survey_date.desc'),
  cursor: z.string().max(200).regex(/^[A-Za-z0-9_-]+$/).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).default(50),
}).strict().superRefine(checkRange)

export const planIdParam = z.object({ planId: z.string().regex(/^[A-Za-z0-9-]{1,40}$/) }).strict()

// Cursors are opaque to clients: base64url of [sort, sortValue, plan_id].
const cursorShape = z.tuple([z.enum(SORTS), z.string().max(40), z.string().regex(/^[A-Za-z0-9-]{1,40}$/)])

export function encodeCursor(sort, row) {
  const value = sort.startsWith('survey_date') ? row.survey_date : row.plan_id
  return Buffer.from(JSON.stringify([sort, value, row.plan_id])).toString('base64url')
}

export function decodeCursor(cursor, sort) {
  let parsed
  try { parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) } catch { return null }
  const r = cursorShape.safeParse(parsed)
  if (!r.success || r.data[0] !== sort) return null
  if (sort.startsWith('survey_date') && !isoDate.safeParse(r.data[1]).success) return null
  return { value: r.data[1], planId: r.data[2] }
}
