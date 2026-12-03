create table billing_events (
  provider text not null,
  event_id text not null,
  type text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text,
  primary key (provider, event_id)
);

alter table subscriptions
  add column interval text,
  add column seats integer not null default 1,
  add column cancel_at_period_end boolean not null default false,
  add column current_period_start timestamptz,
  add column price_key text;

create unique index subscriptions_provider_subscription on subscriptions (provider, provider_subscription_id) where provider_subscription_id is not null;
create index subscriptions_provider_customer on subscriptions (provider, provider_customer_id) where provider_customer_id is not null;
