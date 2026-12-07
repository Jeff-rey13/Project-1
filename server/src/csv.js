// CSV helpers with the same formula injection guard as the frontend export.
const RISKY = /^[=+\-@\t\r]/

export function cell(v) {
  let s = String(v ?? '')
  if (typeof v === 'string' && RISKY.test(s)) s = "'" + s
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export const line = values => values.map(cell).join(',') + '\n'
