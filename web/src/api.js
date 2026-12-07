// Talks to the Plan Room API. The frontend holds no keys of any kind.
const BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')

// Pure: turns filter state into the API's query string. Lists are comma
// separated; empty values are left out.
export function buildQuery(filters, sort, extra = {}) {
  const p = new URLSearchParams()
  const list = (k, v) => { if (v?.length) p.set(k, v.join(',')) }
  list('types', filters.types)
  list('towns', filters.towns)
  list('stages', filters.stages)
  if (filters.from) p.set('from', filters.from)
  if (filters.to) p.set('to', filters.to)
  if (filters.query?.trim()) p.set('q', filters.query.trim().slice(0, 200))
  if (sort) p.set('sort', `${sort.key}.${sort.dir}`)
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  return p.toString()
}

async function get(path, signal) {
  const res = await fetch(`${BASE}${path}`, { signal, headers: { Accept: 'application/json' } })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error?.message || `Request failed (${res.status})`)
  }
  return res.json()
}

export function fetchPlans(filters, sort, { cursor, limit }, signal) {
  return get(`/api/plans?${buildQuery(filters, sort, { cursor, limit })}`, signal)
}

export function fetchFacets(filters, signal) {
  return get(`/api/plans/facets?${buildQuery(filters)}`, signal)
}

export function csvUrl(filters, sort) {
  return `${BASE}/api/plans.csv?${buildQuery(filters, sort)}`
}
