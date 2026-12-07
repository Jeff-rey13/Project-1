// Streaming parsers. Each yields { lineNo, record } or { lineNo, error }
// and never holds more than one record in memory. File content is only
// ever treated as data.
import { createInterface } from 'node:readline'
import { parse as csvParse } from 'csv-parse'
import StreamJson from 'stream-json'
import Pick from 'stream-json/filters/Pick.js'
import StreamArray from 'stream-json/streamers/StreamArray.js'
import { pipeline } from 'node:stream'
import { PLAN_COLUMNS } from '../schemas/imports.js'

const MAX_RECORD_BYTES = 64 * 1024
export class FileError extends Error {}

async function* parseCsv(input) {
  const parser = input.pipe(csvParse({
    bom: true, columns: header => checkHeader(header), skip_empty_lines: true,
    max_record_size: MAX_RECORD_BYTES, relax_column_count: false, info: true,
  }))
  try {
    for await (const { record, info } of parser) yield { lineNo: info.lines, record }
  } catch (err) {
    if (err instanceof FileError) throw err
    throw new FileError(`Not a readable CSV file (${err.code || 'parse error'} near line ${err.lines ?? '?'}).`)
  }
}

function checkHeader(header) {
  const cols = header.map(h => String(h).trim().toLowerCase())
  const unknown = cols.filter(c => !PLAN_COLUMNS.includes(c))
  if (unknown.length) throw new FileError(`Unknown column(s) in header: ${unknown.slice(0, 5).join(', ').slice(0, 120)}`)
  const missing = ['plan_id', 'survey_type', 'town', 'block', 'survey_date', 'status', 'surveyor', 'file_format']
    .filter(c => !cols.includes(c))
  if (missing.length) throw new FileError(`Missing column(s): ${missing.join(', ')}`)
  if (new Set(cols).size !== cols.length) throw new FileError('Duplicate column names in header.')
  return cols
}

async function* parseNdjson(input) {
  const lines = createInterface({ input, crlfDelay: Infinity })
  let lineNo = 0
  for await (const line of lines) {
    lineNo++
    if (!line.trim()) continue
    if (line.length > MAX_RECORD_BYTES) { yield { lineNo, error: 'line is longer than 64 KB' }; continue }
    let v
    try { v = JSON.parse(line) } catch { yield { lineNo, error: 'not valid JSON' }; continue }
    if (!v || typeof v !== 'object' || Array.isArray(v)) { yield { lineNo, error: 'each line must be a JSON object' }; continue }
    yield { lineNo, record: v }
  }
}

async function* parseGeojson(input) {
  // pipeline() destroys every stage if one fails, so a parse error surfaces here.
  const features = pipeline(input, StreamJson.parser(), Pick.pick({ filter: 'features' }), StreamArray.streamArray(), () => {})
  let seen = 0
  try {
    for await (const { key, value: f } of features) {
      seen++
      const lineNo = key + 1
      if (!f || f.type !== 'Feature' || typeof f.properties !== 'object' || f.properties === null || Array.isArray(f.properties)) {
        yield { lineNo, error: 'not a GeoJSON Feature with properties' }
        continue
      }
      const record = { ...f.properties }
      if (f.geometry) {
        const g = f.geometry
        if (g.type !== 'Point' || !Array.isArray(g.coordinates) || g.coordinates.length < 2) {
          yield { lineNo, error: 'geometry must be a Point' }
          continue
        }
        record.lon = g.coordinates[0]
        record.lat = g.coordinates[1]
      }
      yield { lineNo, record }
    }
  } catch {
    throw new FileError('Not a readable GeoJSON FeatureCollection.')
  }
  if (seen === 0) throw new FileError('No features found. Expected a GeoJSON FeatureCollection.')
}

export function parseRows(format, input) {
  if (format === 'csv') return parseCsv(input)
  if (format === 'ndjson') return parseNdjson(input)
  if (format === 'geojson') return parseGeojson(input)
  throw new FileError('Unsupported format.')
}
