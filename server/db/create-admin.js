// One-off: creates the first admin from ADMIN_EMAIL and ADMIN_PASSWORD.
// Run once, then remove both values from the environment.
// Pass --reset-password to change the password of an existing admin.
import postgres from 'postgres'
import { loadConfig, dbOptions } from '../src/config.js'
import { hashPassword } from '../src/auth/passwords.js'

const cfg = loadConfig(['owner', 'admin'])
const reset = process.argv.includes('--reset-password')
const email = cfg.ADMIN_EMAIL.trim().toLowerCase()
const sql = postgres(cfg.DATABASE_OWNER_URL, dbOptions(cfg, { max: 1 }))

try {
  const passwordHash = await hashPassword(cfg.ADMIN_PASSWORD)
  const [existing] = await sql`select id from users where email = ${email}`
  if (existing && !reset) {
    console.error('An account with that email already exists. Use --reset-password to change its password.')
    process.exitCode = 1
  } else if (existing) {
    await sql`update users set password_hash = ${passwordHash}, role = 'admin', disabled = false where id = ${existing.id}`
    await sql`delete from sessions where user_id = ${existing.id}`
    console.log('admin password reset; existing sessions ended')
  } else {
    await sql`insert into users (email, password_hash, role) values (${email}, ${passwordHash}, 'admin')`
    console.log('admin created')
  }
} finally {
  await sql.end()
}
