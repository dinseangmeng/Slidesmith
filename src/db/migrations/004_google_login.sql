alter table users add column email_verified_at timestamptz;

create table user_identities (
  provider text not null,
  provider_user_id text not null,
  user_id uuid not null references users (id) on delete cascade,
  email text not null,
  created_at timestamptz not null default now(),
  primary key (provider, provider_user_id)
);
create index user_identities_user on user_identities (user_id);

create table oauth_states (
  state_hash text primary key,
  nonce text not null,
  code_verifier text not null,
  next text not null,
  expires_at timestamptz not null
);
