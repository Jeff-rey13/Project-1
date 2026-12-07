// Creates or updates the two login roles the app runs as:
//   plan_room_api     member of plan_room_reader and plan_room_app
//   plan_room_worker  member of plan_room_importer
// Passwords come from the environment and are passed as bind parameters,
// never spliced into SQL text.
import postgres from 'postgres'
import { loadConfig, dbOptions } from '../src/config.js'

const cfg = loadConfig(['owner', 'roles'])
const sql = postgres(cfg.DATABASE_OWNER_URL, dbOptions(cfg, { max: 1 }))

const logins = [
  { name: 'plan_room_api', password: cfg.API_DB_PASSWORD, groups: ['plan_room_reader', 'plan_room_app'] },
  { name: 'plan_room_worker', password: cfg.WORKER_DB_PASSWORD, groups: ['plan_room_importer'] },
]

try {
  for (const { name, password, groups } of logins) {
    await sql.begin(async tx => {
      await tx`select set_config('plan_room.role_name', ${name}, true), set_config('plan_room.role_pw', ${password}, true)`
      await tx`do $$
        declare r text := current_setting('plan_room.role_name');
        begin
          if not exists (select 1 from pg_roles where rolname = r) then
            execute format('create role %I login', r);
          end if;
          execute format('alter role %I with login nosuperuser nocreatedb nocreaterole password %L',
                         r, current_setting('plan_room.role_pw'));
        end $$`
      for (const g of groups) await tx`grant ${tx(g)} to ${tx(name)}`
    })
    console.log(`role ${name} ready`)
  }
} finally {
  await sql.end()
}
