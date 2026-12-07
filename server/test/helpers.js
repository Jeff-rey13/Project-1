import postgres from 'postgres'
import pino from 'pino'
import { createApp } from '../src/app.js'
import { TEST_DB, PASSWORDS } from './global-setup.js'

const base = () => new URL(process.env.TEST_PG_URL)

export function connect(role) {
  const u = base()
  u.username = role === 'owner' ? u.username : role === 'worker' ? 'plan_room_worker' : 'plan_room_api'
  if (role !== 'owner') u.password = role === 'worker' ? PASSWORDS.worker : PASSWORDS.api
  u.pathname = `/${TEST_DB}`
  return postgres(u.toString(), { max: 4, onnotice() {} })
}

export const testConfig = {
  NODE_ENV: 'test', isProd: false, TRUST_PROXY: false,
  corsOrigins: ['http://localhost:5173'], API_ORIGIN: 'http://localhost:8787',
  SESSION_IDLE_MINUTES: 30, SESSION_ABSOLUTE_HOURS: 8,
}

export const silentLogger = pino({ level: 'silent' })

export function makeApp(sql, extra = {}) {
  return createApp({ sql, config: { ...testConfig, ...extra.config }, logger: silentLogger, ...extra })
}
