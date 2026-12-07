-- 001: survey plans, imports, audit events and least-privilege roles.
-- Ported from supabase/schema.sql. Supabase RLS and its anon/authenticated
-- roles are dropped: access is now controlled by database roles and the API.

create extension if not exists postgis;
create extension if not exists pgcrypto;

-- Group roles. Neither can log in; login roles are granted membership
-- outside the migrations, so no password ever lives in a migration file.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'plan_room_reader') then
    create role plan_room_reader nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'plan_room_importer') then
    create role plan_room_importer nologin;
  end if;
  -- API bookkeeping: import records, audit events and (from 002) sign-in.
  -- Never writes survey_plans.
  if not exists (select 1 from pg_roles where rolname = 'plan_room_app') then
    create role plan_room_app nologin;
  end if;
end
$$;

create table imports (
  id               uuid primary key default gen_random_uuid(),
  status           text not null default 'created' check (status in (
                     'created', 'uploaded', 'staging', 'staged', 'merging',
                     'merged', 'undoing', 'undone', 'failed', 'rejected', 'duplicate')),
  file_name        text not null check (char_length(file_name) between 1 and 255),
  format           text not null check (format in ('csv', 'ndjson', 'geojson')),
  size_bytes       bigint not null check (size_bytes > 0 and size_bytes <= 2147483648),
  object_key       text not null unique,
  upload_id        text,
  sha256           text check (sha256 ~ '^[0-9a-f]{64}$'),
  total_rows       integer not null default 0,
  valid_rows       integer not null default 0,
  rejected_rows    integer not null default 0,
  merged_rows      integer not null default 0,
  error_report_key text,
  error_message    text,
  created_by       bigint,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index imports_sha256_idx on imports (sha256) where status = 'merged';

create table survey_plans (
  id          bigint generated always as identity primary key,
  plan_id     text unique not null check (char_length(plan_id) between 1 and 40),
  survey_type text not null check (survey_type in ('Engineering Topo', '3D LiDAR Interior', 'Recess Area')),
  town        text not null check (char_length(town) between 1 and 60),
  block       text not null check (char_length(block) between 1 and 20),
  survey_date date not null,
  status      text not null check (status in ('Requested', 'Fieldwork', 'Processing', 'QC', 'Approved')),
  surveyor    text not null check (char_length(surveyor) between 1 and 80),
  file_format text not null check (file_format in ('DWG', 'LAS', 'PDF')),
  lat         double precision not null check (lat between 1.15 and 1.48),
  lon         double precision not null check (lon between 103.6 and 104.1),
  geom        geometry(Point, 4326)
                generated always as (st_setsrid(st_makepoint(lon, lat), 4326)) stored,
  street      text check (char_length(street) <= 120),
  postal      text check (postal ~ '^[0-9]{6}$'),
  -- Provenance of the location fields. Workflow fields are simulated either way.
  source      text not null default 'synthetic'
                check (source in ('synthetic', 'hdb-onemap', 'import')),
  import_id   uuid references imports (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index survey_plans_filters_idx on survey_plans (town, survey_type, status);
create index survey_plans_date_idx    on survey_plans (survey_date desc, plan_id desc);
create index survey_plans_geom_idx    on survey_plans using gist (geom);
create index survey_plans_street_idx  on survey_plans (street);
create index survey_plans_import_idx  on survey_plans (import_id);

-- Valid rows from an import wait here until the merge. Unlogged: it is
-- rebuilt from the uploaded file if lost, so it does not need WAL.
create unlogged table import_staging (
  id          bigint generated always as identity primary key,
  import_id   uuid not null references imports (id) on delete cascade,
  line_no     integer not null,
  plan_id     text not null,
  survey_type text not null,
  town        text not null,
  block       text not null,
  survey_date date not null,
  status      text not null,
  surveyor    text not null,
  file_format text not null,
  lat         double precision not null,
  lon         double precision not null,
  street      text,
  postal      text
);

create index import_staging_import_idx on import_staging (import_id, id);

-- Who did what and when.
create table plan_events (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor_id   bigint,
  action     text not null check (action in (
               'import.created', 'import.staged', 'import.merged', 'import.undone',
               'import.failed', 'status.changed', 'export.csv')),
  plan_id    text,
  import_id  uuid references imports (id) on delete set null,
  detail     jsonb not null default '{}'
);

create index plan_events_at_idx on plan_events (at desc);

-- OneMap results, so a re-run never re-requests an address.
create table geocode_cache (
  query      text primary key,
  found      boolean not null,
  lat        double precision,
  lon        double precision,
  postal     text,
  fetched_at timestamptz not null default now()
);

-- Reader: SELECT on plans only.
grant usage on schema public to plan_room_reader, plan_room_importer, plan_room_app;
grant select on survey_plans to plan_room_reader;

-- Importer: writes plans, staging, import progress, events and the geocode cache.
grant select, insert, update, delete on survey_plans, import_staging, geocode_cache to plan_room_importer;
grant select, update on imports to plan_room_importer;
grant insert on plan_events to plan_room_importer;

-- App: create and track imports, record events. No access to plan rows beyond reader.
grant select, insert, update on imports to plan_room_app;
grant insert on plan_events to plan_room_app;
