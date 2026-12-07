// Applies numbered migrations in order, once each, as the database owner.
// An applied migration that has since been edited stops the run: add a new one.
import { readdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import PgBoss from 'pg-boss'
import { loadConfig, dbOptions } from '../src/config.js'
import { QUEUES } from '../src/jobs.js'

const dir = fileURLToPath(new URL('./migrations/', import.meta.url))
const cfg = loadConfig(['owner'])
const sql = postgres(cfg.DATABASE_OWNER_URL, dbOptions(cfg, { max: 1 }))

try {
  await sql`create table if not exists schema_migrations (
    name text primary key, checksum text not null, applied_at timestamptz not null default now())`
  const applied = new Map((await sql`select name, checksum from schema_migrations`).map(r => [r.name, r.checksum]))
  const files = (await readdir(dir)).filter(f => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort()

  for (const name of files) {
    const body = await readFile(dir + name, 'utf8')
    // Hash with LF line endings so a Windows checkout does not look like an edit.
    const checksum = createHash('sha256').update(body.replace(/\r\n/g, '\n')).digest('hex')
    if (applied.has(name)) {
      if (applied.get(name) !== checksum) throw new Error(`${name} changed after it was applied. Add a new migration instead.`)
      continue
    }
    await sql.begin(async tx => {
      await tx.file(dir + name)
      await tx`insert into schema_migrations (name, checksum) values (${name}, ${checksum})`
    })
    console.log(`applied ${name}`)
  }

  // pg-boss keeps its own schema. Create it here, as the owner, so neither
  // runtime role needs CREATE on the database.
  const boss = new PgBoss({ connectionString: cfg.DATABASE_OWNER_URL, ssl: dbOptions(cfg).ssl || undefined, supervise: false, schedule: false })
  boss.on('error', () => {})
  await boss.start()
  for (const q of Object.values(QUEUES)) await boss.createQueue(q, { retryLimit: 0 })
  await boss.stop({ graceful: false, wait: true })
  await sql`grant usage on schema pgboss to plan_room_app, plan_room_importer`
  await sql`grant select, insert, update, delete on all tables in schema pgboss to plan_room_app, plan_room_importer`
  console.log('migrations up to date')
} finally {
  await sql.end()
}
