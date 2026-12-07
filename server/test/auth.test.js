import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { connect, makeApp } from './helpers.js'
import { browser } from './session.js'
import { hashPassword } from '../src/auth/passwords.js'
import { requireRole } from '../src/auth/middleware.js'

let sql, owner, app
const ADMIN = { email: 'admin@example.test', password: 'correct horse battery staple' }
const SURVEYOR = { email: 'surveyor@example.test', password: 'another long password 42' }

beforeAll(async () => {
  sql = connect('api')
  owner = connect('owner')
  await owner`delete from users`
  for (const [u, role] of [[ADMIN, 'admin'], [SURVEYOR, 'surveyor']]) {
    await owner`insert into users (email, password_hash, role) values (${u.email}, ${await hashPassword(u.password)}, ${role})`
  }
  // A protected route to prove requireRole: only admins may call it.
  app = makeApp(sql, {
    extraRoutes: [a => a.post('/api/test/admin-only', requireRole('admin'), c => c.json({ ok: true }))],
  })
})
afterAll(async () => { await sql.end(); await owner.end() })

describe('sign-in', () => {
  it('signs in, sets a hardened session cookie, and stores only a hash', async () => {
    const b = browser(app)
    const r = await b.signIn(ADMIN.email, ADMIN.password)
    expect(r.status).toBe(200)
    expect(r.body.user).toEqual({ email: ADMIN.email, role: 'admin' })
    const cookie = r.headers.getSetCookie().find(c => c.startsWith('__Host-pr_session='))
    expect(cookie).toMatch(/HttpOnly/)
    expect(cookie).toMatch(/Secure/)
    expect(cookie).toMatch(/SameSite=Strict/)
    const raw = b.jar.get('__Host-pr_session')
    const stored = await owner`select id_hash from sessions where id_hash = ${raw}`
    expect(stored).toHaveLength(0)
    expect((await b.get('/api/auth/me')).body.user.email).toBe(ADMIN.email)
  })

  it('gives the same answer for a wrong password and an unknown account', async () => {
    const wrong = await browser(app).signIn(ADMIN.email, 'nope nope nope')
    const unknown = await browser(app).signIn('ghost@example.test', 'nope nope nope')
    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(wrong.body).toEqual(unknown.body)
  })

  it('rotates the session id on sign-in and destroys it on sign-out', async () => {
    const b = browser(app)
    await b.signIn(ADMIN.email, ADMIN.password)
    const first = b.jar.get('__Host-pr_session')
    await b.post('/api/auth/sign-in', ADMIN)
    const second = b.jar.get('__Host-pr_session')
    expect(second).not.toBe(first)
    // The old id no longer works.
    const stale = browser(app)
    stale.jar.set('__Host-pr_session', first)
    expect((await stale.get('/api/auth/me')).status).toBe(401)

    expect((await b.post('/api/auth/sign-out')).status).toBe(200)
    const after = browser(app)
    after.jar.set('__Host-pr_session', second)
    expect((await after.get('/api/auth/me')).status).toBe(401)
  })

  it('expires idle sessions', async () => {
    const b = browser(app)
    await b.signIn(ADMIN.email, ADMIN.password)
    await owner`update sessions set last_seen_at = now() - interval '2 hours'`
    expect((await b.get('/api/auth/me')).status).toBe(401)
  })

  it('rate limits repeated failures on one account', async () => {
    const fresh = makeApp(sql)
    const codes = []
    for (let i = 0; i < 7; i++) codes.push((await browser(fresh).signIn(SURVEYOR.email, 'wrong password')).status)
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401])
    expect(codes.at(-1)).toBe(429)
  })

  it('rejects unknown keys in the body', async () => {
    const b = browser(app)
    await b.get('/api/auth/csrf')
    expect((await b.post('/api/auth/sign-in', { ...ADMIN, role: 'admin' })).status).toBe(400)
  })
})

describe('CSRF and Origin', () => {
  it('rejects a POST without the CSRF token', async () => {
    const b = browser(app)
    await b.get('/api/auth/csrf')
    b.csrf = null
    const r = await b.post('/api/auth/sign-in', ADMIN)
    expect(r.status).toBe(403)
    expect(r.body.error.code).toBe('bad_csrf')
  })

  it('rejects a POST from another origin', async () => {
    const b = browser(app, 'https://evil.example')
    const r = await b.signIn(ADMIN.email, ADMIN.password)
    expect(r.status).toBe(403)
    expect(r.body.error.code).toBe('bad_origin')
  })

  it('rejects a POST with no Origin header', async () => {
    const b = browser(app, null)
    const r = await b.signIn(ADMIN.email, ADMIN.password)
    expect(r.status).toBe(403)
  })
})

describe('authorization', () => {
  it('401 when signed out', async () => {
    const b = browser(app)
    await b.get('/api/auth/csrf')
    expect((await b.post('/api/test/admin-only')).status).toBe(401)
  })

  it('403 for the wrong role', async () => {
    const b = browser(app)
    await b.signIn(SURVEYOR.email, SURVEYOR.password)
    expect((await b.post('/api/test/admin-only')).status).toBe(403)
  })

  it('200 for an admin', async () => {
    const b = browser(app)
    await b.signIn(ADMIN.email, ADMIN.password)
    expect((await b.post('/api/test/admin-only')).status).toBe(200)
  })
})
