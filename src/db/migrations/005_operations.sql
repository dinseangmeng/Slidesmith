alter table users add column terms_accepted_at timestamptz;
alter table users add column suspended_at timestamptz;

create table auth_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  kind text not null check (kind in ('verify_email', 'reset_password')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index auth_tokens_user_kind on auth_tokens (user_id, kind);

create table error_events (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  source text not null default 'server',
  message text not null,
  stack text not null default '',
  path text not null default '',
  request_id text not null default '',
  user_id uuid references users (id) on delete set null,
  workspace_id uuid references workspaces (id) on delete set null
);
create index error_events_created on error_events (created_at desc);
