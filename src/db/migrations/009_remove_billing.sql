-- Slidesmith is open source and self-hosted: no plans, credits or payments.
drop table if exists billing_events;
drop table if exists credit_ledger;
drop function if exists credit_ledger_is_append_only();
drop table if exists usage_limits;
drop table if exists subscriptions;
alter table jobs drop column if exists credits_charged;
