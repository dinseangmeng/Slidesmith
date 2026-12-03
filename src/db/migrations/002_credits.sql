create table subscriptions (
  workspace_id uuid primary key references workspaces (id) on delete cascade,
  plan text not null default 'free',
  status text not null default 'active',
  current_period_end timestamptz,
  provider text,
  provider_customer_id text,
  provider_subscription_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into subscriptions (workspace_id) select id from workspaces on conflict do nothing;

create table usage_limits (
  plan text primary key,
  monthly_credits integer not null,
  signup_grant integer not null,
  max_slides_per_deck integer not null,
  max_brand_styles integer not null,
  updated_at timestamptz not null default now()
);

create table credit_ledger (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references workspaces (id) on delete restrict,
  amount integer not null check (amount <> 0),
  reason text not null check (reason in ('signup_grant', 'monthly_refill', 'top_up', 'reserve', 'release', 'charge', 'refund', 'adjustment')),
  job_id uuid,
  idempotency_key text unique,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index credit_ledger_workspace on credit_ledger (workspace_id, id desc);
create index credit_ledger_job on credit_ledger (job_id) where job_id is not null;
create unique index credit_ledger_one_reserve_per_job on credit_ledger (job_id) where reason = 'reserve';
create unique index credit_ledger_one_release_per_job on credit_ledger (job_id) where reason = 'release';
create unique index credit_ledger_one_charge_per_job on credit_ledger (job_id) where reason = 'charge';

create function credit_ledger_is_append_only() returns trigger as $$
begin
  raise exception 'credit_ledger is append-only: add a correcting row instead of changing history';
end;
$$ language plpgsql;

create trigger credit_ledger_no_update_delete
  before update or delete on credit_ledger
  for each row execute function credit_ledger_is_append_only();

alter table jobs drop constraint jobs_deck_id_fkey;
alter table jobs add constraint jobs_deck_id_fkey foreign key (deck_id) references decks (id) on delete set null;
