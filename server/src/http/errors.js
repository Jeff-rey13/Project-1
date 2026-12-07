// Stable error responses: { error: { code, message } }. Never a stack trace or SQL.
import { HTTPException } from 'hono/http-exception'

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export const badRequest = (message = 'The request is not valid.', details) => new ApiError(400, 'invalid_request', message, details)
export const notFound = (message = 'Not found.') => new ApiError(404, 'not_found', message)

// Parses input with a zod schema, or throws a 400 that lists the failing
// fields and why, without echoing the submitted values back.
export function validate(schema, input) {
  const r = schema.safeParse(input)
  if (r.success) return r.data
  const details = r.error.issues.map(i => ({
    field: i.path.join('.') || null,
    problem: i.code === 'unrecognized_keys' ? `unknown key(s): ${i.keys.join(', ')}` : i.message,
  }))
  throw badRequest('The request is not valid.', details)
}

export function errorHandler(logger) {
  return (err, c) => {
    if (err instanceof ApiError) {
      const body = { error: { code: err.code, message: err.message } }
      if (err.details) body.error.details = err.details
      return c.json(body, err.status)
    }
    if (err instanceof HTTPException) {
      const status = err.status
      const code = status === 413 ? 'payload_too_large' : status === 429 ? 'rate_limited' : 'http_error'
      return c.json({ error: { code, message: err.message || 'Request failed.' } }, status)
    }
    logger.error({ reqId: c.get('requestId'), err: { name: err.name, message: err.message, code: err.code } }, 'unhandled error')
    return c.json({ error: { code: 'internal', message: 'Something went wrong.' } }, 500)
  }
}

export const notFoundHandler = c => c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404)
