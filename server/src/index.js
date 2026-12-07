// API process entry point.
import { serve } from '@hono/node-server'
import postgres from 'postgres'
import pino from 'pino'
import { loadConfig, dbOptions } from './config.js'
import PgBoss from 'pg-boss'
import { createApp } from './app.js'
import { createStorage } from './storage.js'

const config = loadConfig(['api', 'storage'])
const logger = pino({ level: config.isProd ? 'info' : 'debug', redact: ['req.headers.cookie', 'password', 'token'] })
const sql = postgres(config.DATABASE_URL, dbOptions(config, { max: 10, idle_timeout: 30 }))

const storage = createStorage(config)
// The API only sends jobs; the worker runs them. Schema changes happen in db:migrate.
const boss = new PgBoss({ connectionString: config.DATABASE_URL, ssl: config.isProd ? { rejectUnauthorized: true } : undefined,
  migrate: false, supervise: false, schedule: false })
boss.on('error', err => logger.error({ err: { message: err.message } }, 'pg-boss error'))
await boss.start()

const app = createApp({ sql, config, logger, storage, boss })
const server = serve({ fetch: app.fetch, port: config.PORT }, info => logger.info({ port: info.port }, 'api listening'))

async function shutdown() {
  server.close()
  await boss.stop({ graceful: false })
  await sql.end({ timeout: 5 })
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
