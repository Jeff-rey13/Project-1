// Session loading, CSRF and Origin checks, and role checks.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { ApiError } from '../http/errors.js'
import { touchSession } from '../db/auth.js'

export const SESSION_COOKIE = '__Host-pr_session'
export const CSRF_COOKIE = '__Host-pr_csrf'
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export const newToken = () => randomBytes(32).toString('base64url')
export const sha256 = s => createHash('sha256').update(s).digest('hex')

const cookieBase = { httpOnly: true, secure: true, sameSite: 'Strict', path: '/' }

export function setSessionCookie(c, id, hours) {
  setCookie(c, SESSION_COOKIE, id, { ...cookieBase, maxAge: hours * 3600 })
}
export const clearSessionCookie = c => deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true })

export function issueCsrf(c) {
  const token = newToken()
  setCookie(c, CSRF_COOKIE, token, cookieBase)
  return token
}

// Puts the signed-in user, if any, on the context. Never throws for a
// missing or stale session: authorization is decided per route.
export function loadSession({ sql, config }) {
  return async (c, next) => {
    const id = getCookie(c, SESSION_COOKIE)
    if (id && /^[A-Za-z0-9_-]{43}$/.test(id)) {
      const user = await touchSession(sql, { idHash: sha256(id), idleMinutes: config.SESSION_IDLE_MINUTES })
      if (user) c.set('user', user)
      else clearSessionCookie(c)
    }
    await next()
  }
}

// Every state-changing request must come from an allowed Origin and carry
// an X-CSRF-Token header that matches the CSRF cookie.
export function csrfProtect({ allowedOrigins }) {
  return async (c, next) => {
    if (UNSAFE.has(c.req.method)) {
      const origin = c.req.header('origin')
      if (!origin || !allowedOrigins.includes(origin)) throw new ApiError(403, 'bad_origin', 'Request origin is not allowed.')
      const header = c.req.header('x-csrf-token') || ''
      const cookie = getCookie(c, CSRF_COOKIE) || ''
      const a = Buffer.from(header), b = Buffer.from(cookie)
      if (!cookie || a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new ApiError(403, 'bad_csrf', 'Missing or invalid CSRF token.')
      }
    }
    await next()
  }
}

// Deny by default: a protected route names the roles it accepts.
export function requireRole(...roles) {
  return async (c, next) => {
    const user = c.get('user')
    if (!user) throw new ApiError(401, 'unauthenticated', 'Sign in to continue.')
    if (!roles.includes(user.role)) throw new ApiError(403, 'forbidden', 'You do not have access to this.')
    await next()
  }
}
