// The one place configuration is read. Each process asks for what it needs
// and fails at startup if anything required is missing or malformed.
// Error messages name the variable, never its value.
import { z } from 'zod'

const bool = z.enum(['true', 'false']).transform(v => v === 'true')
const pgUrl = z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL')

const shapes = {
  common: {
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  },
  owner: {
    DATABASE_OWNER_URL: pgUrl,
  },
  roles: {
    API_DB_PASSWORD: z.string().min(16),
    WORKER_DB_PASSWORD: z.string().min(16),
  },
  api: {
    PORT: z.coerce.number().int().min(1).max(65535).default(8787),
    DATABASE_URL: pgUrl,
    CORS_ORIGINS: z.string().min(1),
    API_ORIGIN: z.string().url().default('http://localhost:8787'),
    TRUST_PROXY: bool.default('false'),
    SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(30),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(72).default(8),
  },
  worker: {
    WORKER_DATABASE_URL: pgUrl,
    ONEMAP_TOKEN: z.string().optional(),
    REJECT_THRESHOLD: z.coerce.number().min(0).max(1).default(0.05),
  },
  origin: {
    API_ORIGIN: z.string().url().default('http://localhost:8787'),
  },
  storage: {
    S3_ENDPOINT: z.string().url(),
    S3_PUBLIC_ENDPOINT: z.string().url(),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET: z.string().regex(/^[a-z0-9.-]{3,63}$/),
    S3_ACCESS_KEY_ID: z.string().min(3),
    S3_SECRET_ACCESS_KEY: z.string().min(8),
    S3_FORCE_PATH_STYLE: bool.default('true'),
  },
  admin: {
    ADMIN_EMAIL: z.string().email().max(254),
    ADMIN_PASSWORD: z.string().min(12).max(256),
  },
}

export function loadConfig(parts, env = process.env) {
  const shape = Object.assign({}, shapes.common, ...parts.map(p => shapes[p]))
  const result = z.object(shape).safeParse(env)
  if (!result.success) {
    const names = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`)
    throw new Error(`Invalid configuration:\n  ${names.join('\n  ')}`)
  }
  const cfg = result.data
  cfg.isProd = cfg.NODE_ENV === 'production'
  if (cfg.CORS_ORIGINS) cfg.corsOrigins = cfg.CORS_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
  return cfg
}

// TLS is required for any database outside local development.
export function dbOptions(cfg, extra = {}) {
  return {
    ssl: cfg.isProd ? 'require' : false,
    onnotice: () => {},
    ...extra,
  }
}
