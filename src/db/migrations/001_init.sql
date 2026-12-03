create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text,
  display_name text not null default '',
  created_at timestamptz not null default now()
);
create unique index users_email_key on users (lower(email));

create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'personal' check (kind in ('personal', 'team')),
  created_at timestamptz not null default now()
);

create table workspace_members (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'member')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index workspace_members_user on workspace_members (user_id);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index sessions_user on sessions (user_id);

create table brand_styles (
  id text primary key,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  created_by uuid references users (id) on delete set null,
  name text not null default '',
  created_at timestamptz not null default now()
);
create index brand_styles_workspace on brand_styles (workspace_id);

create table decks (
  id text primary key,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  created_by uuid references users (id) on delete set null,
  title text not null default '',
  style_id text,
  created_at timestamptz not null default now()
);
create index decks_workspace on decks (workspace_id);

create table uploads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  deck_id text references decks (id) on delete cascade,
  style_id text references brand_styles (id) on delete cascade,
  created_by uuid references users (id) on delete set null,
  kind text not null,
  file_name text not null,
  storage_key text not null,
  size_bytes bigint not null default 0,
  created_at timestamptz not null default now()
);
create index uploads_workspace on uploads (workspace_id);

create table jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  user_id uuid references users (id) on delete set null,
  deck_id text references decks (id) on delete cascade,
  type text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed')),
  payload jsonb not null default '{}',
  progress jsonb,
  result jsonb,
  error text,
  cancel_requested boolean not null default false,
  ai_cost numeric(12, 6) not null default 0,
  credits_charged integer not null default 0,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create unique index jobs_one_active_per_deck on jobs (deck_id) where deck_id is not null and status in ('queued', 'running');
create index jobs_queue on jobs (created_at) where status = 'queued';
create index jobs_workspace_recent on jobs (workspace_id, created_at desc);
