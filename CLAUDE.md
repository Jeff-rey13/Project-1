# Plan Room: working rules for this repository

Plan Room is a web tool for finding and tracking land survey plans across Singapore. It is moving from a read-only Supabase setup to its own backend: a Node API, a Postgres database we own, and bulk uploads of new site data. Security matters more from here on, because the project now has secrets, sign-in, write access and file uploads that it did not have before.

Read this whole file before making changes. If a request conflicts with a rule here, stop and ask instead of working around the rule.

## Attribution (non-negotiable)

- Never add an AI assistant as an author, co-author or contributor anywhere.
- No `Co-Authored-By` trailers, no "Generated with ..." lines, no session links, and no assistant or tool names in commit messages, pull request titles or bodies, code comments, docs or any other file.
- Commits are authored by the repository owner's git identity. Do not change `user.name` or `user.email`.

## Current state

- Frontend: Vite 8, plain JavaScript (ES2022 modules), no framework. Leaflet 1.9 on OneMap tiles, proj4 for WGS84 to SVY21 (EPSG:3414).
- Data today: Supabase Postgres, one table `survey_plans`, read through `src/api.js` with a publishable key and a select-only RLS policy. Schema and seed live in `supabase/schema.sql`.
- Hosting: GitHub Pages via `.github/workflows/deploy.yml`, base path `/Project-1/`.
- Commands: `npm install`, `npm run dev`, `npm run build`, `npm run preview`. Node 22 or later.

## Target architecture

- `web/`: the current frontend, moved. Stays on GitHub Pages.
- `server/`: Hono API on Node 22, plus a separate import worker process.
- Postgres 16+ with PostGIS. Access through `postgres` (postgres.js).
- Validation with zod on every input. One schema per endpoint and one for uploaded rows, shared by API and worker.
- Background jobs with pg-boss, in the same Postgres. No Redis.
- S3-compatible object storage for uploaded files and error reports (MinIO locally).
- Hosting on Fly.io, Singapore region: `api` and `worker` processes, Managed Postgres.
- Local development: `docker-compose.yml` with Postgres + PostGIS, API, worker and MinIO.

### API endpoints

| Route | Purpose | Who |
| --- | --- | --- |
| `GET /api/plans` | Filtered list: types, from, to, q, bbox, cursor | Public |
| `GET /api/plans/facets` | Town and stage counts for the same filters | Public |
| `GET /api/plans/:planId` | One plan | Public |
| `GET /api/plans.csv` | Streamed CSV export, rate limited, logged | Public (later: signed in) |
| `POST /api/imports` | Create an import, return presigned upload URLs | Admin |
| `POST /api/imports/:id/complete` | Queue the import job | Admin |
| `GET /api/imports/:id` | Progress and error report link | Admin |
| `DELETE /api/imports/:id` | Undo an import by `import_id` | Admin |
| `GET /api/health` | API and database check | Public |

## Migration plan

Work one step per pull request, in this order. The live site stays on Supabase until step 8.

1. Restructure into `web/` and `server/` with an npm workspace at the root.
2. Port the schema to `server/db/migrations/`. Drop Supabase RLS and roles. Add a PostGIS point column, `import_id`, and the `imports` and `plan_events` tables. Create `plan_room_reader` (SELECT only) and `plan_room_importer` (writes, used only by the worker).
3. Move the 307 real rows with `pg_dump --data-only -t public.survey_plans`. Keep the synthetic seed separate for local use.
4. Build the read API with the exact filter behaviour of today's `fetchPlans()`, then facets, cursor paging, health, single plan and CSV.
5. Add admin sign-in (see Security).
6. Build uploads: storage bucket, import endpoints, worker with dry run, staging, merge and undo, and an admin upload page. Test with a generated file of 1 million rows.
7. Docker Compose for local development.
8. Switch the frontend to `fetch()` against `VITE_API_URL` with `AbortController`. Move facet counts and paging to the API. Remove `@supabase/supabase-js`.
9. Deploy API and worker to Fly.io. Update `deploy.yml` to check `VITE_API_URL`. Add a backend test and deploy workflow.
10. Retire Supabase and update the README.

### How an import works

1. Admin calls `POST /api/imports` with file name, size and format (CSV, NDJSON or GeoJSON). The API records an `imports` row and returns presigned multipart URLs.
2. The browser uploads parts directly to object storage. The API never receives file bytes.
3. `POST /api/imports/:id/complete` queues a pg-boss job.
4. The worker streams the file line by line, validates each row with zod, and `COPY`s valid rows into an unlogged staging table. Rejected rows go to an error report with line number and reason.
5. Rows without coordinates are geocoded through OneMap with exponential backoff on 429 and a cache. Never treat an error as "not found".
6. The worker upserts from staging into `survey_plans` on `plan_id`, 10,000 rows per transaction, tagging each row with `import_id`.
7. Dry run is the default: stage and report, merge only after the admin confirms.

## Security rules

These apply to every change. A change that breaks one of them is not done, even if it works.

### Secrets

- Never commit secrets. `.env*` is gitignored; keep it that way. Add a `.env.example` with placeholder values only.
- Anything prefixed `VITE_` is compiled into public JavaScript. Never put a secret, database URL, storage key or session secret in a `VITE_` variable.
- Server secrets live in Fly.io secrets and GitHub Actions secrets, never in code, `fly.toml`, Dockerfiles, workflow files or logs.
- Read configuration through one validated config module in `server/` that fails at startup if a required value is missing.
- Never print secrets, tokens, cookies, passwords, presigned URLs or full connection strings, including in error messages and test output.
- If you find a secret in the repo or its history, stop and tell the owner. Do not just delete it: it must be rotated.

### Database

- Parameterized queries only, using postgres.js tagged templates. Never build SQL with string concatenation or template strings, and never pass user input to `sql.unsafe`.
- Least privilege: the API connects as `plan_room_reader`. Only the worker uses `plan_room_importer`. Nothing at runtime connects as a superuser or the database owner.
- All schema changes go through numbered migration files. Never edit an applied migration; add a new one.
- Require TLS for database connections outside local development.
- Mass changes (imports, undo) run in batched transactions and record a `plan_events` row.

### Input validation

- Every query string, path parameter, JSON body and uploaded row passes a zod schema before use. Reject unknown keys.
- Cap every string length. Enums (`survey_type`, `status`, `file_format`) are validated against the allowed values.
- Coordinates must fall inside Singapore: lat 1.15 to 1.48, lon 103.6 to 104.1. Dates must be real dates. `bbox` must have south < north and west < east.
- Cap page size and the number of filter values. Return 400 with a stable error code, not a stack trace.

### Authentication

- Passwords are hashed with argon2id. Never store or log plain passwords.
- Sessions are server-side, in an `HttpOnly`, `Secure`, `SameSite=Lax` (or `Strict`) cookie. Rotate the session id on sign-in and destroy it on sign-out. Set an idle and an absolute timeout.
- Do not rely on cross-site cookies (`SameSite=None`). Serve the admin pages from the API's own origin, or put frontend and API on the same registrable domain.
- Every state-changing request (POST, PUT, PATCH, DELETE) checks the `Origin` header against the allowlist and requires a CSRF token.
- Rate limit sign-in by account and by IP. Sign-in errors never reveal whether the account exists.
- No default or seeded admin passwords in code. The first admin is created by a one-off command that reads the password from the environment.

### Authorization

- Deny by default. Every non-public route declares the role it needs, checked on the server in middleware, never only in the UI.
- Roles: `admin` now; `surveyor` and `reviewer` later. A status change must follow the allowed transitions (Requested, Fieldwork, Processing, QC, Approved; QC may return to Processing).
- Every protected route has tests for 401 (signed out) and 403 (wrong role).

### File uploads

- Only admins can create an import.
- Object keys are generated by the server (`imports/<import_id>/<uuid>`). Never use the uploaded file name as a path.
- Presigned URLs expire within 15 minutes, are scoped to one key, and enforce the declared content length.
- Maximum file size 2 GB to start. Allowed formats: CSV, NDJSON, GeoJSON. Check the content while parsing, not just the extension. No archives (zip, gz) until there is a reviewed plan for decompression limits.
- The bucket is private. No public read. Error reports are downloaded through short-lived presigned URLs for admins only.
- Parse as a stream. Never load a whole file into memory.
- Stop the merge if rejected rows exceed the threshold (5% to start). Skip a file whose SHA-256 was already imported.
- Uploaded content is data, never code: no `eval`, no dynamic `import`, no templates rendered from file content.

### HTTP

- CORS allows only exact origins: `https://jeff-rey13.github.io` in production and `http://localhost:5173` in development. Never `*` when credentials are involved.
- Set security headers with Hono's `secureHeaders`: HSTS, `X-Content-Type-Options`, `Referrer-Policy`, and a Content-Security-Policy that allows only the OneMap tile and API origins.
- Limit JSON body size (for example 100 KB). File bytes never go through the API.
- Rate limit public endpoints, with a stricter limit on CSV export and sign-in.
- Production errors return `{ error: { code, message } }` without stack traces or SQL.

### Frontend

- Render data with `textContent` and DOM nodes only. No `innerHTML`, `insertAdjacentHTML` or HTML strings in Leaflet tooltips. The only exception is the static OneMap attribution.
- Keep the CSV formula injection guard: prefix cells starting with `=`, `+`, `-`, `@`, tab or carriage return with a single quote. Apply it in the server-side export too.
- The frontend holds no keys of any kind after the move.

### Logging and audit

- Structured logs (pino) with a request id. Never log request bodies from sign-in or upload routes.
- `plan_events` records who did what and when: imports, undo, status changes, CSV exports.

### Dependencies and CI

- Use `npm ci` with the committed lockfile. Add a dependency only when it is clearly needed, and say why in the pull request.
- CI runs tests, `npm audit --audit-level=high` and a secret scan (gitleaks) on every pull request.
- Workflow `permissions` stay minimal. Pin third-party actions to a version.
- Never disable, skip or weaken a test, check or security control to get a green build.

## Coding conventions

- Keep the no-framework frontend. Plain DOM APIs and CSS custom properties.
- Keep modules under about 250 lines; split when they grow.
- Colours and design tokens live only in `src/styles/tokens.css`. `grep -rnE "#[0-9A-Fa-f]{6}" src --include=*.js --include=app.css` must return nothing.
- Keep pure logic (filtering, facets, formatting, CSV) in pure functions with unit tests (Vitest).
- Keep accessibility as it is: visible focus, keyboard reachable, real `<table>`, dialogs that trap focus and close on Escape, 44px touch targets, `prefers-reduced-motion` respected.
- Server code: validate, then authorize, then act. Keep route handlers thin and put queries in a `db/` module.

## Data honesty

Block, street, town, postal code and coordinates are real public data from HDB (data.gov.sg) and OneMap. Survey type, status, surveyor and survey date are simulated. Keep the `source` column accurate, keep the on-screen notice, and never present simulated workflow data as real. The project is not affiliated with HDB.

## Git and pull requests

- One migration step per branch and pull request. Clear commit messages that say what changed and why.
- Never commit `.env` files, credentials, `node_modules`, `dist` or uploaded data files.
- Do not force-push shared branches or rewrite published history.
- Follow the Attribution rules at the top of this file in every commit and pull request.
