-- Slidesmith has no accounts: everything belongs to one built-in local workspace.
insert into workspaces (id, name, kind) values ('00000000-0000-4000-8000-000000000002', 'Local workspace', 'personal') on conflict (id) do nothing;
insert into users (id, email, email_canonical, display_name, email_verified_at) values ('00000000-0000-4000-8000-000000000001', 'local@slidesmith.invalid', 'local@slidesmith.invalid', 'You', now()) on conflict (id) do nothing;
insert into workspace_members (workspace_id, user_id, role) values ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'owner') on conflict do nothing;

update decks set workspace_id = '00000000-0000-4000-8000-000000000002', created_by = '00000000-0000-4000-8000-000000000001';
update brand_styles set workspace_id = '00000000-0000-4000-8000-000000000002', created_by = '00000000-0000-4000-8000-000000000001';
update uploads set workspace_id = '00000000-0000-4000-8000-000000000002', created_by = '00000000-0000-4000-8000-000000000001';
update jobs set workspace_id = '00000000-0000-4000-8000-000000000002', user_id = '00000000-0000-4000-8000-000000000001';
update users set onboarding_done_at = (select max(onboarding_done_at) from users) where id = '00000000-0000-4000-8000-000000000001';

delete from users where id <> '00000000-0000-4000-8000-000000000001';
delete from workspaces where id <> '00000000-0000-4000-8000-000000000002';

drop table if exists sessions;
drop table if exists auth_tokens;
alter table users drop column if exists password_hash;
alter table users drop column if exists suspended_at;
