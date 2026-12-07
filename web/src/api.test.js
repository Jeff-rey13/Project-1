import { describe, it, expect } from 'vitest'
import { buildQuery } from './api.js'

const none = { types: [], from: '', to: '', query: '', towns: [], stages: [] }

describe('buildQuery', () => {
  it('leaves out empty filters', () => {
    expect(buildQuery(none)).toBe('')
  })

  it('joins lists with commas and adds sort and paging', () => {
    const q = new URLSearchParams(buildQuery(
      { ...none, types: ['Recess Area', 'Engineering Topo'], towns: ['Bedok'], stages: ['QC'], from: '2024-01-01' },
      { key: 'survey_date', dir: 'desc' },
      { limit: 200, cursor: 'abc' },
    ))
    expect(q.get('types')).toBe('Recess Area,Engineering Topo')
    expect(q.get('towns')).toBe('Bedok')
    expect(q.get('stages')).toBe('QC')
    expect(q.get('from')).toBe('2024-01-01')
    expect(q.get('sort')).toBe('survey_date.desc')
    expect(q.get('limit')).toBe('200')
    expect(q.get('cursor')).toBe('abc')
  })

  it('trims search text and never sends a blank search', () => {
    expect(new URLSearchParams(buildQuery({ ...none, query: '  Blk 512  ' })).get('q')).toBe('Blk 512')
    expect(buildQuery({ ...none, query: '   ' })).toBe('')
  })
})
