// Drives a full import through the running API and worker, the way the admin
// page does: sign in, presigned multipart upload, dry run, merge.
//   API_URL=http://localhost:8787 ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/e2e-import.js file.csv [--undo]
import { open, stat } from 'node:fs/promises'
import { basename } from 'node:path'

const base = process.env.API_URL || 'http://localhost:8787'
const file = process.argv[2]
const cookies = new Map()
let csrf = null

async function call(method, path, body) {
  const headers = { Origin: base, Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') }
  if (csrf) headers['X-CSRF-Token'] = csrf
  if (body) headers['Content-Type'] = 'application/json'
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  for (const c of res.headers.getSetCookie()) { const [p] = c.split(';'); const i = p.indexOf('='); cookies.set(p.slice(0, i), p.slice(i + 1)) }
  const data = await res.json()
  if (data.csrfToken) csrf = data.csrfToken
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data.error?.code}`)
  return data
}

async function waitFor(id, label) {
  const t0 = Date.now()
  for (;;) {
    const imp = await call('GET', `/api/imports/${id}`)
    if (!['uploaded', 'staging', 'merging', 'undoing'].includes(imp.status)) {
      console.log(`${label}: ${imp.status} in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
        { total: imp.total_rows, valid: imp.valid_rows, rejected: imp.rejected_rows, merged: imp.merged_rows })
      return imp
    }
    await new Promise(r => setTimeout(r, 1000))
  }
}

await call('GET', '/api/auth/csrf')
await call('POST', '/api/auth/sign-in', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })
const { size } = await stat(file)
const imp = await call('POST', '/api/imports', { fileName: basename(file), sizeBytes: size, format: 'csv' })
const fh = await open(file)
const parts = []
const t0 = Date.now()
for (const p of imp.parts) {
  const buf = Buffer.alloc(p.size)
  await fh.read(buf, 0, p.size, (p.partNumber - 1) * imp.partSize)
  const res = await fetch(p.url, { method: 'PUT', body: buf })
  if (!res.ok) throw new Error(`part ${p.partNumber} failed: ${res.status}`)
  parts.push({ partNumber: p.partNumber, etag: res.headers.get('etag') })
}
await fh.close()
console.log(`upload: ${(size / 1048576).toFixed(0)} MB in ${imp.parts.length} parts, ${((Date.now() - t0) / 1000).toFixed(1)}s`)
await call('POST', `/api/imports/${imp.id}/complete`, { parts })
const staged = await waitFor(imp.id, 'dry run')
if (staged.status === 'staged') {
  await call('POST', `/api/imports/${imp.id}/complete`, { merge: true })
  await waitFor(imp.id, 'merge')
  if (process.argv.includes('--undo')) {
    await call('DELETE', `/api/imports/${imp.id}`)
    await waitFor(imp.id, 'undo')
  }
}
