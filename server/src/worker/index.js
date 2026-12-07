// Import worker process. The only process that connects as plan_room_worker.
import postgres from 'postgres'
import PgBoss from 'pg-boss'
import pino from 'pino'
import { loadConfig, dbOptions } from '../config.js'
import { createStorage } from '../storage.js'
import { QUEUES } from '../jobs.js'
import { createGeocoder } from './geocode.js'
import { stageImport, mergeImport, undoImport } from './jobs.js'

const config = loadConfig(['worker', 'storage'])
const logger = pino({ level: config.isProd ? 'info' : 'debug' })
const sql = postgres(config.WORKER_DATABASE_URL, dbOptions(config, { max: 4 }))
const storage = createStorage(config)
const geocode = createGeocoder({ sql, token: config.ONEMAP_TOKEN })
const deps = { sql, storage, geocode, threshold: config.REJECT_THRESHOLD, logger }

const boss = new PgBoss({
  connectionString: config.WORKER_DATABASE_URL,
  ssl: config.isProd ? { rejectUnauthorized: true } : undefined,
  migrate: false, supervise: true, schedule: false,
})
boss.on('error', err => logger.error({ err: { message: err.message } }, 'pg-boss error'))

const handlers = { [QUEUES.stage]: stageImport, [QUEUES.merge]: mergeImport, [QUEUES.undo]: undoImport }

await boss.start()
for (const [queue, run] of Object.entries(handlers)) {
  await boss.work(queue, { batchSize: 1, pollingIntervalSeconds: 2 }, async ([job]) => {
    const { importId } = job.data
    logger.info({ queue, importId }, 'job started')
    const started = Date.now()
    await run(deps, importId)
    logger.info({ queue, importId, ms: Date.now() - started }, 'job finished')
  })
}
logger.info('worker ready')

async function shutdown() {
  await boss.stop({ graceful: true, timeout: 30_000 })
  await sql.end({ timeout: 5 })
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
