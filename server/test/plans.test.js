import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { connect, makeApp } from './helpers.js'

let sql, owner, app
const get = (path, init) => app.request(path, init)
const json = async (path) => { const r = await get(path); return { status: r.status, body: await r.json() } }

beforeAll(async () => {
  sql = connect('api')
  owner = connect('owner')
  app = makeApp(sql)
})
afterAll(async () => { await sql.end(); await owner.end() })

describe('GET /api/plans', () => {
  it('returns a first page newest first with a cursor', async () => {
    const { status, body } = await json('/api/plans?limit=10')
    expect(status).toBe(200)
    expect(body.items).toHaveLength(10)
    expect(body.nextCursor).toBeTruthy()
    const dates = body.items.map(p => p.survey_date)
    expect([...dates].sort().reverse()).toEqual(dates)
  })

  it('pages through every row exactly once', async () => {
    const [{ n }] = await owner`select count(*)::int as n from survey_plans`
    const seen = new Set()
    let cursor = null
    do {
      const { body } = await json(`/api/plans?limit=50&sort=plan_id.asc${cursor ? `&cursor=${cursor}` : ''}`)
      for (const p of body.items) { expect(seen.has(p.plan_id)).toBe(false); seen.add(p.plan_id) }
      cursor = body.nextCursor
    } while (cursor)
    expect(seen.size).toBe(n)
  })

  it('applies the same filters as the old fetchPlans()', async () => {
    const { body } = await json('/api/plans?types=Recess%20Area&from=2024-01-01&limit=200')
    const [{ n }] = await owner`select count(*)::int as n from survey_plans where survey_type = 'Recess Area' and survey_date >= '2024-01-01'`
    expect(body.items.length).toBe(Math.min(n, 200))
    expect(body.items.every(p => p.survey_type === 'Recess Area' && p.survey_date >= '2024-01-01')).toBe(true)
  })

  it('cleans search input like the frontend did', async () => {
    const { status, body } = await json(`/api/plans?q=${encodeURIComponent("REC'; drop table x;--")}`)
    expect(status).toBe(200)
    expect(Array.isArray(body.items)).toBe(true)
  })

  it('filters by bbox', async () => {
    const { body } = await json('/api/plans?bbox=103.89,1.39,103.92,1.41&limit=200')
    expect(body.items.every(p => p.lon >= 103.89 && p.lon <= 103.92 && p.lat >= 1.39 && p.lat <= 1.41)).toBe(true)
  })

  it.each([
    ['unknown key', 'evil=1'],
    ['bad type', 'types=Nope'],
    ['bad date', 'from=2024-02-30'],
    ['reversed range', 'from=2025-01-01&to=2024-01-01'],
    ['bad bbox order', 'bbox=104,1.4,103.9,1.3'],
    ['page too big', 'limit=5000'],
    ['bad cursor', 'cursor=abc'],
  ])('rejects %s with 400', async (_, qs) => {
    const { status, body } = await json(`/api/plans?${qs}`)
    expect(status).toBe(400)
    expect(body.error.code).toBe('invalid_request')
    expect(JSON.stringify(body)).not.toMatch(/stack|select |postgres/i)
  })
})

describe('GET /api/plans/facets', () => {
  it('counts towns across stages and stages across towns', async () => {
    const all = (await json('/api/plans/facets')).body
    const town = all.towns[0].town
    const filtered = (await json(`/api/plans/facets?towns=${encodeURIComponent(town)}&stages=Approved`)).body
    expect(filtered.towns.length).toBe(all.towns.length)
    const [{ n }] = await owner`select count(*)::int as n from survey_plans where town = ${town}`
    expect(Object.values(filtered.stages).reduce((a, b) => a + b, 0)).toBe(n)
    expect(filtered.total).toBe(filtered.stages.Approved || 0)
  })
})

describe('GET /api/plans/:planId', () => {
  it('returns one plan, 404s a missing one and 400s a bad id', async () => {
    const [{ plan_id }] = await owner`select plan_id from survey_plans limit 1`
    expect((await json(`/api/plans/${plan_id}`)).body.plan_id).toBe(plan_id)
    expect((await json('/api/plans/NOPE-0000-0000')).status).toBe(404)
    expect((await json('/api/plans/bad%20id!')).status).toBe(400)
  })
})

describe('GET /api/plans.csv', () => {
  it('streams CSV, guards formulas and logs the export', async () => {
    const before = (await owner`select count(*)::int as n from plan_events where action = 'export.csv'`)[0].n
    const r = await get('/api/plans.csv?types=Recess%20Area')
    expect(r.headers.get('content-type')).toMatch(/text\/csv/)
    const text = await r.text()
    expect(text.split('\n')[0]).toMatch(/^Plan no\.,Type.*,SVY21 E,SVY21 N,Source$/)
    expect(text.split('\n')[1]).toMatch(/,\d{5}\.\d{2},\d{5}\.\d{2},/)
    await new Promise(res => setTimeout(res, 100))
    const after = (await owner`select count(*)::int as n from plan_events where action = 'export.csv'`)[0].n
    expect(after).toBe(before + 1)
  })

  it('rate limits CSV exports', async () => {
    const fresh = makeApp(sql)
    const codes = []
    for (let i = 0; i < 7; i++) codes.push((await fresh.request('/api/plans.csv?types=Recess%20Area')).status)
    expect(codes.slice(0, 5).every(c => c === 200)).toBe(true)
    expect(codes.at(-1)).toBe(429)
  })
})

describe('HTTP hygiene', () => {
  it('health reports the database', async () => {
    expect((await json('/api/health')).body).toEqual({ status: 'ok', database: 'up' })
  })

  it('sets security headers and exact-origin CORS', async () => {
    const ok = await get('/api/health', { headers: { Origin: 'http://localhost:5173' } })
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:5173')
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff')
    expect(ok.headers.get('content-security-policy')).toMatch(/default-src 'self'/)
    const bad = await get('/api/health', { headers: { Origin: 'https://evil.example' } })
    expect(bad.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('returns JSON 404 for unknown routes', async () => {
    const { status, body } = await json('/api/nope')
    expect(status).toBe(404)
    expect(body.error.code).toBe('not_found')
  })
})
