// Serves the admin upload page from the API's own origin, so its session
// cookie never has to cross sites.
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveStatic } from '@hono/node-server/serve-static'

const dir = fileURLToPath(new URL('../../public/admin/', import.meta.url))

export function adminPages(app) {
  const root = relative(process.cwd(), dir) || '.'
  app.get('/admin', c => c.redirect('/admin/'))
  app.use('/admin/*', async (c, next) => { await next(); c.header('Cache-Control', 'no-store') })
  app.use('/admin/*', serveStatic({ root, rewriteRequestPath: p => p.replace(/^\/admin/, '') }))
}
