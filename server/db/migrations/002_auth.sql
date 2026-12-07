-- 002: accounts and server-side sessions.

create table users (
  id            bigint generated always as identity primary key,
  email         text not null unique check (email = lower(email) and char_length(email) between 3 and 254),
  password_hash text not null check (password_hash like '$argon2id$%'),
  role          text not null check (role in ('admin', 'surveyor', 'reviewer')),
  disabled      boolean not null default false,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz
);

-- Only a SHA-256 of the session id is stored, so a database read does not
-- yield usable cookies.
create table sessions (
  id_hash      text primary key check (id_hash ~ '^[0-9a-f]{64}$'),
  user_id      bigint not null references users (id) on delete cascade,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null
);

create index sessions_user_idx on sessions (user_id);
create index sessions_expires_idx on sessions (expires_at);

alter table imports add constraint imports_created_by_fk foreign key (created_by) references users (id) on delete set null;
alter table plan_events add constraint plan_events_actor_fk foreign key (actor_id) references users (id) on delete set null;

grant select on users to plan_room_app;
grant update (last_login_at) on users to plan_room_app;
grant select, insert, update, delete on sessions to plan_room_app;
