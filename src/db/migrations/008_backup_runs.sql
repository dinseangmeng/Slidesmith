create table backup_runs (
  id bigserial primary key,
  kind text not null check (kind in ('backup', 'restore_test')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  name text,
  size_bytes bigint,
  offsite text not null default 'not_configured',
  detail jsonb not null default '{}',
  error text
);
create index backup_runs_kind_started on backup_runs (kind, started_at desc);
