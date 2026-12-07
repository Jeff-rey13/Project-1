// Sign-in, sign-out and session status. Request bodies here are never logged.
import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { z } from 'zod'
import { validate, ApiError } from '../http/errors.js'
import { Limiter, clientIp } from '../http/rateLimit.js'
import { verifyPassword } from '../auth/passwords.js'
import { findUserByEmail, createSession, deleteSession, recordLogin, purgeExpiredSessions } from '../db/auth.js'
import { SESSION_COOKIE, newToken, sha256, setSessionCookie, clearSessionCookie, issueCsrf } from '../auth/middleware.js'

const signInBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(256),
}).strict()

const invalid = () => new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.')

export function authRoutes({ sql, config, logger }) {
  const r = new Hono()
  const byIp = new Limiter({ limit: 20, windowMs: 15 * 60_000 })
  const byAccount = new Limiter({ limit: 5, windowMs: 15 * 60_000 })

  r.get('/auth/csrf', c => c.json({ csrfToken: issueCsrf(c) }))

  r.post('/auth/sign-in', async c => {
    const ipWait = byIp.hit(clientIp(c, config.TRUST_PROXY))
    let body
    try { body = await c.req.json() } catch { throw new ApiError(400, 'invalid_request', 'Body must be JSON.') }
    const { email, password } = validate(signInBody, body)
    // Only failures count against an account; a success clears its count.
    const accountKey = sha256(email)
    const wait = Math.max(ipWait, byAccount.check(accountKey))
    if (wait) {
      c.header('Retry-After', String(wait))
      throw new ApiError(429, 'rate_limited', 'Too many sign-in attempts. Try again later.')
    }

    const user = await findUserByEmail(sql, email)
    const ok = await verifyPassword(user?.password_hash, password)
    if (!user || !ok || user.disabled) {
      byAccount.hit(accountKey)
      logger.info({ reqId: c.get('requestId') }, 'sign-in failed')
      throw invalid()
    }

    byAccount.reset(accountKey)
    // Rotate: drop any session this browser already had, then issue a new id.
    const old = getCookie(c, SESSION_COOKIE)
    if (old) await deleteSession(sql, sha256(old))
    const id = newToken()
    await createSession(sql, { idHash: sha256(id), userId: user.id, absoluteHours: config.SESSION_ABSOLUTE_HOURS })
    await recordLogin(sql, user.id)
    purgeExpiredSessions(sql).catch(() => {})
    setSessionCookie(c, id, config.SESSION_ABSOLUTE_HOURS)
    logger.info({ reqId: c.get('requestId'), userId: Number(user.id) }, 'signed in')
    return c.json({ user: { email: user.email, role: user.role }, csrfToken: issueCsrf(c) })
  })

  r.post('/auth/sign-out', async c => {
    const id = getCookie(c, SESSION_COOKIE)
    if (id) await deleteSession(sql, sha256(id))
    clearSessionCookie(c)
    return c.json({ ok: true, csrfToken: issueCsrf(c) })
  })

  r.get('/auth/me', c => {
    const user = c.get('user')
    if (!user) throw new ApiError(401, 'unauthenticated', 'Sign in to continue.')
    return c.json({ user: { email: user.email, role: user.role } })
  })

  return r
}
