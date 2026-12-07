// Builds a fresh test database with migrations, login roles and the synthetic
// seed. Needs TEST_PG_URL: a superuser URL for a disposable Postgres+PostGIS
// server, without a database name, e.g. postgres://postgres:pw@localhost:55432
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'

export const TEST_DB = 'plan_room_test'
export const PASSWORDS = { api: 'test-api-password-123', worker: 'test-worker-password-123' }

export default async function setup() {
  const base = process.env.TEST_PG_URL
  if (!base) throw new Error('Set TEST_PG_URL to a disposable Postgres+PostGIS server to run the tests.')
  const admin = postgres(`${base}/postgres`, { max: 1, onnotice() {} })
  await admin`drop database if exists ${admin(TEST_DB)} with (force)`
  await admin`create database ${admin(TEST_DB)}`
  await admin.end()

  const cwd = fileURLToPath(new URL('..', import.meta.url))
  const env = { ...process.env, NODE_ENV: 'test', DATABASE_OWNER_URL: `${base}/${TEST_DB}`,
    API_DB_PASSWORD: PASSWORDS.api, WORKER_DB_PASSWORD: PASSWORDS.worker }
  for (const script of ['db/migrate.js', 'db/roles.js', 'db/seed.js']) {
    execFileSync(process.execPath, [script], { cwd, env, stdio: 'pipe' })
  }
}
