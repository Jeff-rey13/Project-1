// Admin imports page. Same origin as the API. Renders with textContent only.
const $ = id => document.getElementById(id)
let csrf = null
const BUSY = new Set(['uploaded', 'staging', 'merging', 'undoing'])

async function api(method, path, body) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf
  const res = await fetch(path, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (data.csrfToken) csrf = data.csrfToken
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed (${res.status})`)
    err.status = res.status
    throw err
  }
  return data
}

function show(signedIn, user) {
  $('sign-in').hidden = signedIn
  $('upload').hidden = !signedIn
  $('history').hidden = !signedIn
  $('sign-out').hidden = !signedIn
  $('who').textContent = signedIn ? user.email : ''
  if (signedIn) refresh()
}

async function init() {
  await api('GET', '/api/auth/csrf')
  try {
    const { user } = await api('GET', '/api/auth/me')
    if (user.role !== 'admin') throw new Error('not admin')
    show(true, user)
  } catch {
    show(false)
  }
}

$('sign-in-form').addEventListener('submit', async e => {
  e.preventDefault()
  $('sign-in-error').textContent = ''
  try {
    const { user } = await api('POST', '/api/auth/sign-in', { email: $('email').value, password: $('password').value })
    $('password').value = ''
    if (user.role !== 'admin') { $('sign-in-error').textContent = 'This account cannot manage imports.'; return }
    show(true, user)
  } catch (err) {
    $('sign-in-error').textContent = err.message
  }
})

$('sign-out').addEventListener('click', async () => {
  await api('POST', '/api/auth/sign-out').catch(() => {})
  show(false)
})

$('file').addEventListener('change', () => {
  const name = $('file').files[0]?.name.toLowerCase() || ''
  if (name.endsWith('.csv')) $('format').value = 'csv'
  else if (name.endsWith('.ndjson') || name.endsWith('.jsonl')) $('format').value = 'ndjson'
  else if (name.endsWith('.geojson') || name.endsWith('.json')) $('format').value = 'geojson'
})

function setProgress(done, total) {
  $('progress-bar').style.width = total ? `${Math.round((done / total) * 100)}%` : '0'
}

$('upload-form').addEventListener('submit', async e => {
  e.preventDefault()
  const file = $('file').files[0]
  const status = $('upload-status')
  if (!file) { status.textContent = 'Choose a file first.'; return }
  $('upload-btn').disabled = true
  try {
    status.textContent = 'Preparing upload...'
    const imp = await api('POST', '/api/imports', { fileName: file.name, sizeBytes: file.size, format: $('format').value })
    const done = []
    let sent = 0
    for (const part of imp.parts) {
      const start = (part.partNumber - 1) * imp.partSize
      const res = await fetch(part.url, { method: 'PUT', body: file.slice(start, start + part.size) })
      if (!res.ok) throw new Error(`Upload of part ${part.partNumber} failed.`)
      done.push({ partNumber: part.partNumber, etag: res.headers.get('ETag') })
      sent += part.size
      setProgress(sent, file.size)
      status.textContent = `Uploading... ${Math.round((sent / file.size) * 100)}%`
    }
    await api('POST', `/api/imports/${imp.id}/complete`, { parts: done })
    status.textContent = 'Uploaded. Checking rows (dry run)...'
    $('file').value = ''
    await watch(imp.id)
  } catch (err) {
    status.textContent = err.message
  } finally {
    $('upload-btn').disabled = false
    setProgress(0, 0)
  }
})

async function watch(id) {
  for (;;) {
    const imp = await api('GET', `/api/imports/${id}`)
    await refresh()
    if (!BUSY.has(imp.status)) {
      $('upload-status').textContent = summary(imp)
      return
    }
    await new Promise(r => setTimeout(r, 2000))
  }
}

function summary(imp) {
  if (imp.status === 'staged') return `Checked ${imp.total_rows} rows: ${imp.valid_rows} ready, ${imp.rejected_rows} rejected. Merge to apply.`
  if (imp.status === 'merged') return `Merged ${imp.merged_rows} rows.`
  if (imp.status === 'undone') return 'Undone.'
  return imp.error_message || `Status: ${imp.status}`
}

function button(label, onClick, cls = 'btn-quiet') {
  const b = document.createElement('button')
  b.className = cls
  b.textContent = label
  b.addEventListener('click', onClick)
  return b
}

async function refresh() {
  const { items } = await api('GET', '/api/imports')
  const body = $('imports-body')
  body.textContent = ''
  for (const imp of items) {
    const tr = document.createElement('tr')
    for (const v of [imp.file_name, imp.status, imp.total_rows, imp.rejected_rows, imp.merged_rows]) {
      const td = document.createElement('td')
      td.textContent = String(v)
      tr.appendChild(td)
    }
    const actions = document.createElement('td')
    actions.className = 'actions'
    if (imp.has_error_report) {
      actions.appendChild(button('Error report', async () => {
        const full = await api('GET', `/api/imports/${imp.id}`)
        if (full.errorReportUrl) window.location.assign(full.errorReportUrl)
      }))
    }
    if (imp.status === 'staged') {
      actions.appendChild(button('Merge', async () => {
        if (!confirm(`Merge ${imp.valid_rows} rows into the live plans?`)) return
        await api('POST', `/api/imports/${imp.id}/complete`, { merge: true })
        await watch(imp.id)
      }, 'btn-primary'))
    }
    if (['merged', 'staged', 'rejected', 'duplicate', 'failed', 'created'].includes(imp.status)) {
      const label = imp.status === 'merged' ? 'Undo' : 'Discard'
      actions.appendChild(button(label, async () => {
        const msg = imp.status === 'merged'
          ? 'Undo removes every plan this import last wrote. Continue?'
          : 'Discard this import?'
        if (!confirm(msg)) return
        await api('DELETE', `/api/imports/${imp.id}`)
        await watch(imp.id)
      }))
    }
    tr.appendChild(actions)
    body.appendChild(tr)
  }
}

init()
