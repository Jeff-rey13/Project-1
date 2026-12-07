// Creates the private import bucket and its CORS rule. Safe to re-run.
import { loadConfig } from '../src/config.js'
import { createStorage } from '../src/storage.js'

const cfg = loadConfig(['storage', 'origin'])
await createStorage(cfg).ensureBucket(cfg.API_ORIGIN)
console.log(`bucket ${cfg.S3_BUCKET} ready`)
