alter table jobs add column worker_id text;
create index jobs_running_by_worker on jobs (worker_id) where status = 'running';
