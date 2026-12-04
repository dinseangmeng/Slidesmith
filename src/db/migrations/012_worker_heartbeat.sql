create table worker_heartbeats (
  id text primary key,
  heard_at timestamptz not null default now()
);
create index worker_heartbeats_heard on worker_heartbeats (heard_at desc);
