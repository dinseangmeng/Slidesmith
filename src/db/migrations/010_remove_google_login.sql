-- Sign-in is email and password only, and there are no terms to accept.
drop table if exists oauth_states;
drop table if exists user_identities;
alter table users drop column if exists terms_accepted_at;
