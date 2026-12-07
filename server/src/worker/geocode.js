// OneMap geocoding with a database cache. A throttled or failed request is
// an error, never "not found": only a successful empty search is a miss.
const ENDPOINT = 'https://www.onemap.gov.sg/api/common/elastic/search'
export class GeocodeError extends Error {}

export function createGeocoder({ sql, token, fetchImpl = fetch, maxRetries = 5, baseDelayMs = 500 }) {
  async function lookup(query) {
    const url = new URL(ENDPOINT)
    url.search = new URLSearchParams({ searchVal: query, returnGeom: 'Y', getAddrDetails: 'Y', pageNum: '1' })
    for (let attempt = 0; ; attempt++) {
      let res
      try {
        res = await fetchImpl(url, { headers: token ? { Authorization: token } : {}, signal: AbortSignal.timeout(10_000) })
      } catch {
        if (attempt >= maxRetries) throw new GeocodeError('OneMap unreachable')
        await sleep(baseDelayMs * 2 ** attempt)
        continue
      }
      if (res.status === 429 || res.status >= 500) {
        if (attempt >= maxRetries) throw new GeocodeError(`OneMap returned ${res.status}`)
        await sleep(baseDelayMs * 2 ** attempt)
        continue
      }
      if (!res.ok) throw new GeocodeError(`OneMap returned ${res.status}`)
      const body = await res.json()
      const hit = Array.isArray(body?.results) ? body.results[0] : undefined
      if (!hit) return { found: false }
      const lat = Number(hit.LATITUDE), lon = Number(hit.LONGITUDE)
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { found: false }
      return { found: true, lat, lon, postal: /^\d{6}$/.test(hit.POSTAL) ? hit.POSTAL : null }
    }
  }

  return async function geocode(row) {
    const query = (row.postal || `${row.block.replace(/^blk\s+/i, '')} ${row.street}`).toUpperCase().slice(0, 140)
    const [cached] = await sql`select found, lat, lon, postal from geocode_cache where query = ${query}`
    if (cached) return cached
    const r = await lookup(query)
    await sql`insert into geocode_cache (query, found, lat, lon, postal)
              values (${query}, ${r.found}, ${r.lat ?? null}, ${r.lon ?? null}, ${r.postal ?? null})
              on conflict (query) do nothing`
    return r
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
