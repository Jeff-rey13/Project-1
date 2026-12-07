import '@fontsource-variable/archivo/wdth.css'
import './styles/app.css'
import { fetchPlans, fetchFacets, csvUrl } from './api.js'
import { pluralPlans, formatNumber } from './format.js'
import { renderFilters } from './ui/filters.js'
import { renderStages } from './ui/stages.js'
import { renderMap } from './map.js'
import { renderTable } from './ui/table.js'
import { renderDetails } from './ui/details.js'
import { openFilterSheet } from './ui/sheet.js'

const PAGE = 200
const CSV_MAX = 100_000
const emptyFilters = () => ({ types: [], from: '', to: '', query: '', towns: [], stages: [] })

// All filtering, counting, sorting and paging happen in the API. The client
// holds the pages loaded so far and the facet counts for the current filters.
const state = {
  rows: [],
  nextCursor: null,
  facets: { total: 0, towns: [], stages: {} },
  loading: true,
  loadingMore: false,
  error: null,
  filters: emptyFilters(),
  sort: { key: 'survey_date', dir: 'desc' },
  visibleCount: 50,
  selectedId: null,
}

let controller = null
let debounceTimer = null

export function getState() { return state }

function setState(patch) {
  Object.assign(state, patch)
  renderAll()
}

export function setFilter(patch) {
  Object.assign(state.filters, patch)
  state.visibleCount = 50
  loadPlans()
}

export function setSort(key) {
  if (state.sort.key === key) {
    state.sort.dir = state.sort.dir === 'desc' ? 'asc' : 'desc'
  } else {
    state.sort.key = key
    state.sort.dir = key === 'survey_date' ? 'desc' : 'asc'
  }
  state.visibleCount = 50
  loadPlans()
}

export function setSelected(id) {
  state.selectedId = state.selectedId === id ? null : id
  renderAll()
}

export function showMore() {
  state.visibleCount += 50
  if (state.visibleCount > state.rows.length && state.nextCursor) loadMore()
  else renderAll()
}

export function hasMore() {
  return state.visibleCount < state.rows.length || Boolean(state.nextCursor)
}

export function clearAll() {
  state.filters = emptyFilters()
  state.visibleCount = 50
  state.selectedId = null
  document.getElementById('search').value = ''
  const from = document.getElementById('date-from')
  const to = document.getElementById('date-to')
  if (from) from.value = ''
  if (to) to.value = ''
  document.querySelectorAll('.type-chip').forEach(b => b.setAttribute('aria-pressed', 'false'))
  loadPlans()
}

export function getVisibleRows() { return state.rows }
export function getAllTowns() { return state.facets.towns.map(t => t.town) }
export function getStageCounts() { return state.facets.stages }
export function getTownCounts() {
  return Object.fromEntries(state.facets.towns.map(t => [t.town, t.count]))
}

export function hasActiveFilters() {
  const f = state.filters
  return f.types.length > 0 || f.from || f.to || f.query || f.towns.length > 0 || f.stages.length > 0
}

function activeFilterCount() {
  const f = state.filters
  return [f.types.length, f.from || f.to, f.query, f.towns.length, f.stages.length].filter(Boolean).length
}

function renderAll() {
  renderResultsBar()
  renderCsvButton()
  renderFilters(state)
  renderStages(state)
  renderMap(state)
  renderTable(state)
  renderDetails(state)
}

function renderResultsBar() {
  const el = document.getElementById('results-bar')
  el.textContent = ''

  const filterBtn = document.createElement('button')
  filterBtn.className = 'filter-btn-mobile'
  filterBtn.id = 'filter-toggle'
  const count = activeFilterCount()
  filterBtn.textContent = count > 0 ? `Filters (${count})` : 'Filters'
  filterBtn.addEventListener('click', openFilterSheet)
  el.appendChild(filterBtn)

  if (state.loading) {
    const span = document.createElement('span')
    span.className = 'result-count'
    span.textContent = 'Loading...'
    el.appendChild(span)
    return
  }

  if (state.error) {
    const msg = document.createElement('span')
    msg.className = 'result-count'
    msg.textContent = "Plans didn't load. Check your connection, then retry. "
    const btn = document.createElement('button')
    btn.className = 'btn-text'
    btn.textContent = 'Retry'
    btn.addEventListener('click', loadPlans)
    el.appendChild(msg)
    el.appendChild(btn)
    return
  }

  const countEl = document.createElement('span')
  countEl.className = 'result-count'
  countEl.textContent = pluralPlans(state.facets.total)
  el.appendChild(countEl)

  const meta = document.createElement('span')
  meta.className = 'result-meta'
  meta.textContent = filterSummary()
  el.appendChild(meta)
}

// Reads back the active filters so the strip says what is being shown
function filterSummary() {
  const f = state.filters
  const parts = []
  if (f.types.length) parts.push(f.types.join(', '))
  if (f.towns.length) parts.push(f.towns.join(', '))
  if (f.stages.length) parts.push(f.stages.join(', '))
  if (f.query) parts.push(`matching ${f.query}`)
  const sortLabel = state.sort.key === 'survey_date'
    ? (state.sort.dir === 'desc' ? 'Surveyed, newest first' : 'Surveyed, oldest first')
    : (state.sort.dir === 'asc' ? 'Plan no., A to Z' : 'Plan no., Z to A')
  parts.push(`sorted by ${sortLabel}`)
  if (state.rows.length < state.facets.total) parts.push(`map shows the first ${formatNumber(state.rows.length)}`)
  return parts.join(' · ')
}

function renderCsvButton() {
  const wrap = document.getElementById('csv-wrap')
  wrap.textContent = ''
  if (state.loading || state.error || state.facets.total === 0) return
  const n = Math.min(state.facets.total, CSV_MAX)
  const btn = document.createElement('button')
  btn.className = 'btn-primary'
  btn.id = 'download-csv'
  btn.textContent = `Download CSV (${formatNumber(n)})`
  btn.addEventListener('click', () => { window.location.href = csvUrl(state.filters, state.sort) })
  wrap.appendChild(btn)
}

// Starts a fresh query. Any request still in flight is cancelled, so a slow
// earlier response can never overwrite a newer one.
async function loadPlans() {
  controller?.abort()
  controller = new AbortController()
  const { signal } = controller
  setState({ loading: true, loadingMore: false, error: null })
  try {
    const [page, facets] = await Promise.all([
      fetchPlans(state.filters, state.sort, { limit: PAGE }, signal),
      fetchFacets(state.filters, signal),
    ])
    const stillSelected = page.items.some(r => r.plan_id === state.selectedId)
    setState({ rows: page.items, nextCursor: page.nextCursor, facets, loading: false,
      selectedId: stillSelected ? state.selectedId : null })
  } catch (err) {
    if (err.name === 'AbortError') return
    setState({ loading: false, error: err.message })
  }
}

async function loadMore() {
  if (state.loadingMore || !state.nextCursor) return
  const signal = controller?.signal
  setState({ loadingMore: true })
  try {
    const page = await fetchPlans(state.filters, state.sort, { cursor: state.nextCursor, limit: PAGE }, signal)
    setState({ rows: [...state.rows, ...page.items], nextCursor: page.nextCursor, loadingMore: false })
  } catch (err) {
    if (err.name === 'AbortError') return
    setState({ loadingMore: false, error: err.message })
  }
}

// Search debounce
const searchInput = document.getElementById('search')
searchInput.addEventListener('input', () => {
  clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => setFilter({ query: searchInput.value }), 300)
})

// Keyboard shortcut: / focuses search
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== searchInput) {
    e.preventDefault()
    searchInput.focus()
  }
})

loadPlans()
