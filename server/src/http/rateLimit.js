// Fixed-window rate limiting held in memory. Fine for one API process; move
// to Postgres if the API ever runs as more than one instance.
import { getConnInfo } from '@hono/node-server/conninfo'
import { ApiError } from './errors.js'

export function clientIp(c, trustProxy) {
  if (trustProxy) {
    const cf = c.req.header('cf-connecting-ip')
    if (cf) return cf
    const xff = c.req.header('x-forwarded-for')
    if (xff) return xff.split(',')[0].trim()
  }
  try { return getConnInfo(c).remote.address || 'unknown' } catch { return 'unknown' }
}

export class Limiter {
  constructor({ limit, windowMs }) {
    this.limit = limit
    this.windowMs = windowMs
    this.hits = new Map()
  }

  // Returns seconds to wait, or 0 if the hit is allowed.
  hit(key, now = Date.now()) {
    let h = this.hits.get(key)
    if (!h || now >= h.reset) {
      h = { count: 0, reset: now + this.windowMs }
      this.hits.set(key, h)
      if (this.hits.size > 50_000) this.sweep(now)
    }
    h.count++
    return h.count > this.limit ? Math.ceil((h.reset - now) / 1000) : 0
  }

  // Seconds to wait if the key is already over its limit, without counting a hit.
  check(key, now = Date.now()) {
    const h = this.hits.get(key)
    return h && now < h.reset && h.count >= this.limit ? Math.ceil((h.reset - now) / 1000) : 0
  }

  reset(key) {
    this.hits.delete(key)
  }

  sweep(now) {
    for (const [k, h] of this.hits) if (now >= h.reset) this.hits.delete(k)
  }
}

export function rateLimit(limiter, { trustProxy, scope }) {
  return async (c, next) => {
    const wait = limiter.hit(`${scope}:${clientIp(c, trustProxy)}`)
    if (wait) {
      c.header('Retry-After', String(wait))
      throw new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.')
    }
    await next()
  }
}
