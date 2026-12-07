// Account and session queries.

export async function findUserByEmail(sql, email) {
  const [u] = await sql`select id, email, password_hash, role, disabled from users where email = ${email}`
  return u || null
}

export function createSession(sql, { idHash, userId, absoluteHours }) {
  return sql`insert into sessions (id_hash, user_id, expires_at)
             values (${idHash}, ${userId}, now() + make_interval(hours => ${absoluteHours}))`
}

// Returns the user for a live session and refreshes its idle clock (at most
// once a minute). Expired or idle sessions are deleted and return null.
export async function touchSession(sql, { idHash, idleMinutes }) {
  const [row] = await sql`
    select s.id_hash, s.last_seen_at, s.expires_at, u.id, u.email, u.role, u.disabled,
           (s.expires_at <= now() or s.last_seen_at <= now() - make_interval(mins => ${idleMinutes})) as expired,
           (s.last_seen_at <= now() - interval '1 minute') as stale
    from sessions s join users u on u.id = s.user_id
    where s.id_hash = ${idHash}`
  if (!row) return null
  if (row.expired || row.disabled) {
    await deleteSession(sql, idHash)
    return null
  }
  if (row.stale) await sql`update sessions set last_seen_at = now() where id_hash = ${idHash}`
  return { id: Number(row.id), email: row.email, role: row.role }
}

export function deleteSession(sql, idHash) {
  return sql`delete from sessions where id_hash = ${idHash}`
}

export function recordLogin(sql, userId) {
  return sql`update users set last_login_at = now() where id = ${userId}`
}

export function purgeExpiredSessions(sql) {
  return sql`delete from sessions where expires_at <= now()`
}
