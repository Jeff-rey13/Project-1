// Schemas for import requests and for every uploaded row. The row schema is
// shared by the API (for documentation and tests) and the worker.
import { z } from 'zod'
import { SURVEY_TYPES, STAGES, FILE_FORMATS, SG, isoDate } from './plans.js'

export const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024
export const FORMATS = ['csv', 'ndjson', 'geojson']

export const createImportBody = z.object({
  fileName: z.string().min(1).max(255).regex(/^[^\\/\x00-\x1f]+$/, 'must be a plain file name'),
  sizeBytes: z.number().int().min(1).max(MAX_FILE_BYTES),
  format: z.enum(FORMATS),
}).strict().superRefine((b, ctx) => {
  if (/\.(zip|gz|tgz|bz2|xz|7z|rar|tar)$/i.test(b.fileName)) {
    ctx.addIssue({ code: 'custom', path: ['fileName'], message: 'archives are not accepted' })
  }
})

export const completeImportBody = z.union([
  z.object({
    parts: z.array(z.object({
      partNumber: z.number().int().min(1).max(10_000),
      etag: z.string().min(1).max(200).regex(/^"?[A-Za-z0-9-]+"?$/),
    }).strict()).min(1).max(10_000),
  }).strict(),
  z.object({ merge: z.literal(true) }).strict(),
])

export const importIdParam = z.object({ id: z.string().uuid() }).strict()

// Blank cells mean "not given".
const blank = v => (typeof v === 'string' && v.trim() === '') || v === null ? undefined : v
const text = (max, re) => z.preprocess(v => (typeof v === 'string' ? v.trim() : v),
  re ? z.string().min(1).max(max).regex(re) : z.string().min(1).max(max))
const optText = (max, re) => z.preprocess(blank, text(max, re).optional())
const coord = (min, max) => z.preprocess(blank, z.coerce.number().finite().min(min).max(max).optional())

export const planRow = z.object({
  plan_id: text(40, /^[A-Za-z0-9-]+$/),
  survey_type: z.enum(SURVEY_TYPES),
  town: text(60, /^[A-Za-z' -]+$/),
  block: text(20, /^[A-Za-z0-9 .-]+$/),
  survey_date: z.preprocess(v => (typeof v === 'string' ? v.trim() : v), isoDate),
  status: z.enum(STAGES),
  surveyor: text(80, /^[^\x00-\x1f=+@]/),
  file_format: z.enum(FILE_FORMATS),
  lat: coord(SG.latMin, SG.latMax),
  lon: coord(SG.lonMin, SG.lonMax),
  street: optText(120, /^[A-Za-z0-9 .,'()\/-]+$/),
  postal: optText(6, /^\d{6}$/),
}).strict().superRefine((r, ctx) => {
  if ((r.lat === undefined) !== (r.lon === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['lat'], message: 'lat and lon must be given together' })
  }
  if (r.lat === undefined && !r.postal && !r.street) {
    ctx.addIssue({ code: 'custom', path: ['lat'], message: 'no coordinates and no address to geocode' })
  }
})

export const PLAN_COLUMNS = Object.keys(planRow._def.schema.shape)

// One short reason per rejected row, for the error report.
export function reasonFor(error) {
  return error.issues.slice(0, 3).map(i => {
    if (i.code === 'unrecognized_keys') return `unknown column(s): ${i.keys.join(' ').slice(0, 80)}`
    return `${i.path.join('.') || 'row'}: ${i.message}`
  }).join('; ')
}
