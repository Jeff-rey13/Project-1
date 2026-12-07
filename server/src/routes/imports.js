// Admin-only import routes: validate, then authorize, then act.
// File bytes never pass through the API; browsers upload parts straight to
// storage with presigned URLs.
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { validate, ApiError, notFound } from '../http/errors.js'
import { requireRole } from '../auth/middleware.js'
import { createImportBody, completeImportBody, importIdParam } from '../schemas/imports.js'
import { PART_SIZE, URL_TTL_SECONDS } from '../storage.js'
import { insertImport, getImport, listImports, transition } from '../db/imports.js'
import { logEvent } from '../db/plans.js'
import { QUEUES } from '../jobs.js'

const conflict = message => new ApiError(409, 'invalid_state', message)

async function jsonBody(c) {
  try { return await c.req.json() } catch { throw new ApiError(400, 'invalid_request', 'Body must be JSON.') }
}

function view(imp) {
  const { object_key, upload_id, error_report_key, ...rest } = imp
  return { ...rest, size_bytes: Number(rest.size_bytes), has_error_report: Boolean(error_report_key) }
}

export function importRoutes({ sql, storage, boss }) {
  const r = new Hono()
  r.use('/imports', requireRole('admin'))
  r.use('/imports/*', requireRole('admin'))

  r.get('/imports', async c => c.json({ items: (await listImports(sql)).map(view) }))

  r.post('/imports', async c => {
    const body = validate(createImportBody, await jsonBody(c))
    const id = randomUUID()
    // The key is generated here; the uploaded file name is never a path.
    const key = `imports/${id}/${randomUUID()}`
    const uploadId = await storage.startMultipart(key)
    const count = Math.ceil(body.sizeBytes / PART_SIZE)
    const parts = []
    for (let n = 1; n <= count; n++) {
      const length = n < count ? PART_SIZE : body.sizeBytes - PART_SIZE * (count - 1)
      parts.push({ partNumber: n, size: length, url: await storage.presignPart(key, uploadId, n, length) })
    }
    const user = c.get('user')
    await insertImport(sql, { id, file_name: body.fileName, format: body.format, size_bytes: body.sizeBytes,
      object_key: key, upload_id: uploadId, created_by: user.id })
    await logEvent(sql, { action: 'import.created', actorId: user.id, importId: id,
      detail: { format: body.format, sizeBytes: body.sizeBytes } })
    return c.json({ id, partSize: PART_SIZE, expiresIn: URL_TTL_SECONDS, parts }, 201)
  })

  r.post('/imports/:id/complete', async c => {
    const { id } = validate(importIdParam, c.req.param())
    const body = validate(completeImportBody, await jsonBody(c))
    const imp = await getImport(sql, id)
    if (!imp) throw notFound('No import with that id.')

    if (body.merge) {
      if (!(await transition(sql, id, ['staged'], 'merging'))) throw conflict('Only a staged import can be merged.')
      await boss.send(QUEUES.merge, { importId: id })
      return c.json({ id, status: 'merging' })
    }

    if (imp.status !== 'created') throw conflict('This import has already been uploaded.')
    try {
      await storage.completeMultipart(imp.object_key, imp.upload_id, [...body.parts].sort((a, b) => a.partNumber - b.partNumber))
      const head = await storage.head(imp.object_key)
      if (Number(head.ContentLength) !== Number(imp.size_bytes)) throw new Error('size mismatch')
    } catch {
      await storage.abortMultipart(imp.object_key, imp.upload_id)
      await storage.remove(imp.object_key)
      await transition(sql, id, ['created'], 'failed', { error_message: 'The upload did not complete or its size did not match.' })
      throw new ApiError(400, 'upload_incomplete', 'The upload did not complete or its size did not match.')
    }
    if (!(await transition(sql, id, ['created'], 'uploaded', { upload_id: null }))) throw conflict('This import has already been uploaded.')
    await boss.send(QUEUES.stage, { importId: id })
    return c.json({ id, status: 'uploaded' })
  })

  r.get('/imports/:id', async c => {
    const { id } = validate(importIdParam, c.req.param())
    const imp = await getImport(sql, id)
    if (!imp) throw notFound('No import with that id.')
    const errorReportUrl = imp.error_report_key
      ? await storage.presignGet(imp.error_report_key, `import-${id}-errors.csv`)
      : null
    c.header('Cache-Control', 'no-store')
    return c.json({ ...view(imp), errorReportUrl })
  })

  // Undo a merged import, or discard one that was never merged.
  r.delete('/imports/:id', async c => {
    const { id } = validate(importIdParam, c.req.param())
    const imp = await getImport(sql, id)
    if (!imp) throw notFound('No import with that id.')
    if (imp.status === 'created') {
      await storage.abortMultipart(imp.object_key, imp.upload_id)
      await transition(sql, id, ['created'], 'undone', { upload_id: null })
      return c.json({ id, status: 'undone' })
    }
    if (!(await transition(sql, id, ['merged', 'staged', 'rejected', 'duplicate', 'failed'], 'undoing'))) {
      throw conflict('This import cannot be undone right now.')
    }
    await boss.send(QUEUES.undo, { importId: id })
    return c.json({ id, status: 'undoing' })
  })

  return r
}
