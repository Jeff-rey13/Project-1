// Import records, as seen by the API. The API never touches plan rows.
const PUBLIC_FIELDS = ['id', 'status', 'file_name', 'format', 'size_bytes', 'total_rows', 'valid_rows',
  'rejected_rows', 'merged_rows', 'error_message', 'error_report_key', 'created_at', 'updated_at']

export function insertImport(sql, row) {
  return sql`insert into imports ${sql(row, 'id', 'file_name', 'format', 'size_bytes', 'object_key', 'upload_id', 'created_by')}`
}

export async function getImport(sql, id) {
  const [row] = await sql`select ${sql(PUBLIC_FIELDS)}, object_key, upload_id from imports where id = ${id}`
  return row || null
}

export function listImports(sql) {
  return sql`select ${sql(PUBLIC_FIELDS)} from imports order by created_at desc limit 50`
}

// Moves an import from one status to the next only if it is still in an
// expected state, so a repeated click cannot queue the same job twice.
export async function transition(sql, id, from, to, extra = {}) {
  const rows = await sql`update imports set ${sql({ status: to, ...extra })}, updated_at = now()
                         where id = ${id} and status in ${sql(from)} returning id`
  return rows.length === 1
}
