// API process entry point.
import { serve } from '@hono/node-server'
import postgres from 'postgres'
import pino from 'pino'
import { loadConfig, dbOptions } from './config.js'
import { createApp } from './app.js'

const config = loadConfig(['api'])
const logger = pino({ level: config.isProd ? 'info' : 'debug', redact: ['req.headers.cookie', 'password', 'token'] })
const sql = postgres(config.DATABASE_URL, dbOptions(config, { max: 10, idle_timeout: 30 }))

const app = createApp({ sql, config, logger })
const server = serve({ fetch: app.fetch, port: config.PORT }, info => logger.info({ port: info.port }, 'api listening'))

async function shutdown() {
  server.close()
  await sql.end({ timeout: 5 })
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
