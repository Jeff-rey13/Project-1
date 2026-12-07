// Import flow against real Postgres and S3-compatible storage. Jobs run
// in-process here; a fake boss records what the API queued.
// Needs TEST_S3_ENDPOINT, TEST_S3_ACCESS_KEY_ID and TEST_S3_SECRET_ACCESS_KEY.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { connect, makeApp } from './helpers.js'
import { browser } from './session.js'
import { hashPassword } from '../src/auth/passwords.js'
import { createStorage } from '../src/storage.js'
import { createGeocoder } from '../src/worker/geocode.js'
import { stageImport, mergeImport, undoImport } from '../src/worker/jobs.js'
import { QUEUES } from '../src/jobs.js'
import { silentLogger } from './helpers.js'

const ADMIN = { email: 'imports-admin@example.test', password: 'imports admin password 1' }
const REVIEWER = { email: 'imports-reviewer@example.test', password: 'imports reviewer password 1' }
let sql, wsql, owner, app, storage, queued, deps

const env = name => {
  const v = process.env[name]
  if (!v) throw new Error(`Set ${name} to run the import tests.`)
  return v
}

beforeAll(async () => {
  sql = connect('api'); wsql = connect('worker'); owner = connect('owner')
  storage = createStorage({
    S3_ENDPOINT: env('TEST_S3_ENDPOINT'), S3_PUBLIC_ENDPOINT: env('TEST_S3_ENDPOINT'), S3_REGION: 'us-east-1',
    S3_BUCKET: 'plan-room-test', S3_ACCESS_KEY_ID: env('TEST_S3_ACCESS_KEY_ID'),
    S3_SECRET_ACCESS_KEY: env('TEST_S3_SECRET_ACCESS_KEY'), S3_FORCE_PATH_STYLE: true,
  })
  await storage.ensureBucket('http://localhost:8787')
  for (const [u, role] of [[ADMIN, 'admin'], [REVIEWER, 'reviewer']]) {
    await owner`insert into users (email, password_hash, role) values (${u.email}, ${await hashPassword(u.password)}, ${role})
                on conflict (email) do nothing`
  }
  queued = []
  const boss = { send: async (queue, data) => { queued.push({ queue, data }) } }
  app = makeApp(sql, { storage, boss })
  const fakeFetch = async () => new Response(JSON.stringify({ results: [] }), { status: 200 })
  deps = { sql: wsql, storage, geocode: createGeocoder({ sql: wsql, fetchImpl: fakeFetch }), threshold: 0.05, logger: silentLogger }
})
afterAll(async () => { await sql.end(); await wsql.end(); await owner.end() })

async function admin() {
  const b = browser(app)
  await b.signIn(ADMIN.email, ADMIN.password)
  return b
}

// Uploads text through the presigned flow exactly as the admin page does.
async function upload(b, text, format, name = `test.${format}`) {
  const bytes = Buffer.from(text)
  const created = await b.post('/api/imports', { fileName: name, sizeBytes: bytes.length, format })
  expect(created.status).toBe(201)
  const parts = []
  for (const p of created.body.parts) {
    const start = (p.partNumber - 1) * created.body.partSize
    const res = await fetch(p.url, { method: 'PUT', body: bytes.subarray(start, start + p.size) })
    expect(res.status).toBe(200)
    parts.push({ partNumber: p.partNumber, etag: res.headers.get('etag') })
  }
  const done = await b.post(`/api/imports/${created.body.id}/complete`, { parts })
  expect(done.status).toBe(200)
  return created.body.id
}

const header = 'plan_id,survey_type,town,block,survey_date,status,surveyor,file_format,lat,lon,street,postal'
const row = (id, extra = {}) => {
  const r = { plan_id: id, survey_type: 'Recess Area', town: 'Bedok', block: 'Blk 12', survey_date: '2025-03-04',
    status: 'QC', surveyor: 'Tan W. L.', file_format: 'PDF', lat: 1.3236, lon: 103.9273, street: 'BEDOK NTH ST 1', postal: '460012', ...extra }
  return header.split(',').map(k => r[k] ?? '').join(',')
}
const csv = rows => [header, ...rows].join('\n') + '\n'
const status = async id => (await owner`select * from imports where id = ${id}`)[0]

describe('authorization on import routes', () => {
  const routes = [
    ['get', '/api/imports'],
    ['post', '/api/imports'],
    ['post', '/api/imports/00000000-0000-4000-8000-000000000000/complete'],
    ['get', '/api/imports/00000000-0000-4000-8000-000000000000'],
    ['del', '/api/imports/00000000-0000-4000-8000-000000000000'],
  ]
  it.each(routes)('%s %s is 401 signed out', async (m, path) => {
    const b = browser(app)
    await b.get('/api/auth/csrf')
    expect((await b[m](path)).status).toBe(401)
  })
  it.each(routes)('%s %s is 403 for a reviewer', async (m, path) => {
    const b = browser(app)
    await b.signIn(REVIEWER.email, REVIEWER.password)
    expect((await b[m](path)).status).toBe(403)
  })
})

describe('creating an import', () => {
  it('rejects archives, oversize files and unknown keys', async () => {
    const b = await admin()
    expect((await b.post('/api/imports', { fileName: 'a.zip', sizeBytes: 10, format: 'csv' })).status).toBe(400)
    expect((await b.post('/api/imports', { fileName: 'a.csv', sizeBytes: 3 * 1024 ** 3, format: 'csv' })).status).toBe(400)
    expect((await b.post('/api/imports', { fileName: 'a.csv', sizeBytes: 10, format: 'csv', key: '../x' })).status).toBe(400)
    expect((await b.post('/api/imports', { fileName: '../../etc/passwd', sizeBytes: 10, format: 'csv' })).status).toBe(400)
  })

  it('generates the object key and short-lived URLs', async () => {
    const b = await admin()
    const r = await b.post('/api/imports', { fileName: 'evil name.csv', sizeBytes: 100, format: 'csv' })
    expect(r.body.expiresIn).toBeLessThanOrEqual(900)
    const imp = await status(r.body.id)
    expect(imp.object_key).toMatch(new RegExp(`^imports/${r.body.id}/[0-9a-f-]{36}$`))
    expect(r.body.parts[0].url).toContain('X-Amz-Expires=900')
    expect(r.body.parts[0].url).not.toContain('evil')
  })

  it('refuses a part larger than declared', async () => {
    const b = await admin()
    const r = await b.post('/api/imports', { fileName: 'a.csv', sizeBytes: 10, format: 'csv' })
    const res = await fetch(r.body.parts[0].url, { method: 'PUT', body: Buffer.alloc(50) })
    expect(res.ok).toBe(false)
  })
})

describe('dry run, merge and undo', () => {
  it('stages valid rows, reports rejects, merges on confirm, and undoes', async () => {
    const b = await admin()
    const rows = Array.from({ length: 40 }, (_, i) => row(`IMP-T1-${String(i).padStart(4, '0')}`))
    rows.push(row('IMP-T1-BAD', { survey_type: 'Nope' }))
    const id = await upload(b, csv(rows), 'csv')
    expect(queued.at(-1)).toEqual({ queue: QUEUES.stage, data: { importId: id } })

    await stageImport(deps, id)
    let imp = await status(id)
    expect(imp.status).toBe('staged')
    expect([imp.total_rows, imp.valid_rows, imp.rejected_rows]).toEqual([41, 40, 1])
    expect(imp.sha256).toMatch(/^[0-9a-f]{64}$/)
    // Dry run: nothing reached survey_plans yet.
    expect((await owner`select count(*)::int n from survey_plans where plan_id like 'IMP-T1-%'`)[0].n).toBe(0)

    const view = await b.get(`/api/imports/${id}`)
    expect(view.body.errorReportUrl).toContain('X-Amz-Expires=900')
    const report = await (await fetch(view.body.errorReportUrl)).text()
    expect(report).toMatch(/^line,reason\n42,"?survey_type/)

    expect((await b.post(`/api/imports/${id}/complete`, { merge: true })).status).toBe(200)
    expect((await b.post(`/api/imports/${id}/complete`, { merge: true })).status).toBe(409)
    await mergeImport(deps, id)
    imp = await status(id)
    expect(imp.status).toBe('merged')
    expect(imp.merged_rows).toBe(40)
    const merged = await owner`select count(*)::int n from survey_plans where import_id = ${id} and source = 'import'`
    expect(merged[0].n).toBe(40)
    expect((await owner`select count(*)::int n from import_staging where import_id = ${id}`)[0].n).toBe(0)

    // The same file again is skipped as a duplicate.
    const again = await upload(b, csv(rows), 'csv')
    await stageImport(deps, again)
    expect((await status(again)).status).toBe('duplicate')

    expect((await b.del(`/api/imports/${id}`)).status).toBe(200)
    await undoImport(deps, id)
    expect((await status(id)).status).toBe('undone')
    expect((await owner`select count(*)::int n from survey_plans where import_id = ${id}`)[0].n).toBe(0)
    const events = await owner`select action from plan_events where import_id = ${id} order by id`
    expect(events.map(e => e.action)).toEqual(['import.created', 'import.staged', 'import.merged', 'import.undone'])
  })

  it('stops when rejected rows pass the threshold', async () => {
    const b = await admin()
    const rows = Array.from({ length: 10 }, (_, i) => row(`IMP-T2-${i}`, i < 2 ? { lat: 9.9 } : {}))
    const id = await upload(b, csv(rows), 'csv')
    await stageImport(deps, id)
    const imp = await status(id)
    expect(imp.status).toBe('rejected')
    expect((await owner`select count(*)::int n from import_staging where import_id = ${id}`)[0].n).toBe(0)
  })

  it('fails a CSV with unknown columns without staging anything', async () => {
    const b = await admin()
    const id = await upload(b, 'plan_id,evil\nA,=cmd()\n', 'csv')
    await stageImport(deps, id)
    const imp = await status(id)
    expect(imp.status).toBe('failed')
    expect(imp.error_message).toMatch(/Unknown column/)
  })

  it('reads NDJSON and GeoJSON', async () => {
    const b = await admin()
    const base = { survey_type: 'Engineering Topo', town: 'Bishan', block: 'Blk 3', survey_date: '2024-05-06',
      status: 'Approved', surveyor: 'Lim S. H.', file_format: 'DWG' }
    const nd = [1, 2, 3].map(i => JSON.stringify({ ...base, plan_id: `IMP-ND-${i}`, lat: 1.35, lon: 103.84 })).join('\n') + '\nnot json\n'
    const ndId = await upload(b, nd, 'ndjson')
    await stageImport({ ...deps, threshold: 0.5 }, ndId)
    expect(await status(ndId)).toMatchObject({ status: 'staged', valid_rows: 3, rejected_rows: 1 })

    const gj = JSON.stringify({ type: 'FeatureCollection', features: [1, 2].map(i => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [103.84, 1.35] }, properties: { ...base, plan_id: `IMP-GJ-${i}` },
    })) })
    const gjId = await upload(b, gj, 'geojson')
    await stageImport(deps, gjId)
    expect(await status(gjId)).toMatchObject({ status: 'staged', valid_rows: 2, rejected_rows: 0 })
  })
})

describe('geocoding', () => {
  it('retries 429 and caches a hit', async () => {
    let calls = 0
    const fetchImpl = async () => (++calls < 3
      ? new Response('slow down', { status: 429 })
      : new Response(JSON.stringify({ results: [{ LATITUDE: '1.3984', LONGITUDE: '103.9072', POSTAL: '820101' }] })))
    const geocode = createGeocoder({ sql: wsql, fetchImpl, baseDelayMs: 1 })
    const target = { block: 'Blk 101', street: 'PUNGGOL FIELD GEOTEST' }
    expect(await geocode(target)).toMatchObject({ found: true, lat: 1.3984 })
    expect(calls).toBe(3)
    await geocode(target)
    expect(calls).toBe(3)
  })

  it('treats repeated errors as errors, not as "not found", and does not cache them', async () => {
    const fetchImpl = async () => new Response('down', { status: 503 })
    const geocode = createGeocoder({ sql: wsql, fetchImpl, maxRetries: 1, baseDelayMs: 1 })
    await expect(geocode({ block: 'Blk 9', street: 'ERROR STREET' })).rejects.toThrow(/OneMap returned 503/)
    expect((await owner`select count(*)::int n from geocode_cache where query = '9 ERROR STREET'`)[0].n).toBe(0)
  })
})
