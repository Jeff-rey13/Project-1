// Builds the Hono app from its dependencies, so tests can pass their own.
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { secureHeaders } from 'hono/secure-headers'
import { bodyLimit } from 'hono/body-limit'
import { requestId } from 'hono/request-id'
import { ApiError, errorHandler, notFoundHandler } from './http/errors.js'
import { Limiter, rateLimit } from './http/rateLimit.js'
import { planRoutes } from './routes/plans.js'
import { authRoutes } from './routes/auth.js'
import { loadSession, csrfProtect } from './auth/middleware.js'
import { importRoutes } from './routes/imports.js'
import { adminPages } from './routes/admin.js'
import { ping } from './db/plans.js'

const ONEMAP = 'https://www.onemap.gov.sg'

export function createApp({ sql, config, logger, storage = null, boss = null, extraRoutes = [] }) {
  const app = new Hono()
  const trustProxy = config.TRUST_PROXY
  const publicLimit = rateLimit(new Limiter({ limit: 300, windowMs: 60_000 }), { trustProxy, scope: 'public' })
  const csvLimit = rateLimit(new Limiter({ limit: 5, windowMs: 60_000 }), { trustProxy, scope: 'csv' })

  app.use('*', requestId())
  app.use('*', async (c, next) => {
    const start = performance.now()
    await next()
    // Method, path and status only: never query bodies, cookies or headers.
    logger.info({ reqId: c.get('requestId'), method: c.req.method, path: c.req.path,
      status: c.res.status, ms: Math.round(performance.now() - start) }, 'request')
  })
  app.use('*', secureHeaders({
    strictTransportSecurity: 'max-age=31536000; includeSubDomains',
    xContentTypeOptions: 'nosniff',
    referrerPolicy: 'strict-origin-when-cross-origin',
    xFrameOptions: 'DENY',
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", ONEMAP, 'data:'],
      // The admin page uploads file parts straight to storage.
      connectSrc: ["'self'", ...(storage ? [storage.publicOrigin] : [])],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      objectSrc: ["'none'"],
    },
  }))
  app.use('/api/*', cors({
    origin: origin => (config.corsOrigins.includes(origin) ? origin : null),
    credentials: true,
    allowMethods: ['GET', 'POST', 'DELETE'],
    allowHeaders: ['Content-Type', 'X-CSRF-Token'],
    maxAge: 600,
  }))
  app.use('/api/*', bodyLimit({
    maxSize: 100 * 1024,
    onError: () => { throw new ApiError(413, 'payload_too_large', 'Request body is too large.') },
  }))
  app.use('/api/*', loadSession({ sql, config }))
  app.use('/api/*', csrfProtect({ allowedOrigins: [config.API_ORIGIN, ...config.corsOrigins] }))
  app.use('/api/plans', publicLimit)
  app.use('/api/plans/*', publicLimit)
  app.use('/api/plans.csv', publicLimit)

  app.get('/api/health', async c => {
    try {
      await ping(sql)
      return c.json({ status: 'ok', database: 'up' })
    } catch {
      return c.json({ status: 'degraded', database: 'down' }, 503)
    }
  })

  app.route('/api', planRoutes({ sql, csvLimit, logger }))
  app.route('/api', authRoutes({ sql, config, logger }))
  if (storage && boss) {
    app.route('/api', importRoutes({ sql, storage, boss }))
    adminPages(app)
  }
  for (const mount of extraRoutes) mount(app)

  app.notFound(notFoundHandler)
  app.onError(errorHandler(logger))
  return app
}
