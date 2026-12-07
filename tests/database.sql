\set ON_ERROR_STOP on
begin;

insert into auth.users(id) values
  ('10000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000002');

set local role service_role;
select public.store_profile(
  '{"user_id":"10000000-0000-4000-8000-000000000001","full_name":"Test User","email":"test@example.org","phone":"","links":"","location":""}',
  '{"roles":[],"industries":[],"locations":[],"arrangement":"any","availability":null,"authorized_countries":[],"enrollment":"unknown","needs_sponsorship":"unknown","threshold":70,"paused":false}',
  '[{"kind":"skills","position":0,"content":"TypeScript"}]'
);

select public.sync_board('test:board', '[{
  "external_id":"123","canonical_url":"https://example.org/job/1","company":"Test","title":"Intern",
  "description":"Test description","required":[],"preferred":[],"location":"Remote","arrangement":"remote","content_hash":"v1"
}]');
select public.sync_board('test:other', '[{
  "external_id":"456","canonical_url":"https://example.org/job/1","company":"Test","title":"Intern",
  "description":"Test description","required":[],"preferred":[],"location":"Remote","arrangement":"remote","content_hash":"v1"
}]');
select public.sync_board('test:board', '[]');
select public.sync_board('test:board', '[]');

do $$
declare
  owner uuid := '10000000-0000-4000-8000-000000000001';
  posting uuid := (select id from public.job_postings where canonical_url='https://example.org/job/1');
  revision_id uuid := (select revision from public.profiles where user_id=owner);
  version_id uuid;
begin
  if (select count(*) from public.job_sources where job_id=posting) <> 2
  or (select misses from public.job_sources where source='test:board') <> 2
  or not exists(select 1 from public.active_posting_ids(array['test:board','test:other']) as id where id=posting) then
    raise exception 'Board synchronization or canonical deduplication failed';
  end if;
  insert into public.job_matches(user_id,job_id,score,explanation,conflicts,gaps,fingerprint)
    values(owner,posting,95,array['TypeScript'],array[]::text[],array[]::text[],'match');
  perform public.request_resume(owner,posting);
  update public.generated_resumes set status='generating', fingerprint='test' where user_id=owner and job_id=posting;
  if not public.finish_resume(owner,posting,'test',revision_id,'{"version":1}','Ready') then raise exception 'Could not publish resume'; end if;
  if public.finish_resume(owner,posting,'test',revision_id,'{"version":2}','Ready') then raise exception 'Duplicate publish'; end if;
  select id into version_id from public.latest_resume_versions where user_id=owner and job_id=posting;
  if not public.edit_resume(owner,posting,version_id,'{"version":2}') then raise exception 'Could not create edit'; end if;
  if public.edit_resume(owner,posting,version_id,'{"version":3}') then raise exception 'Stale edit overwrote current version'; end if;
  if public.reserve_ai(owner,'tailor','test',1) is null or public.reserve_ai(owner,'tailor','test',1) is not null then
    raise exception 'Generation limit failed';
  end if;
end $$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$ begin
  if (select count(*) from public.profiles) <> 1 or (select count(*) from public.profile_entries) <> 1
  or (select count(*) from public.latest_resume_versions) <> 1 or (select count(*) from public.notifications) <> 1
  or not exists (select 1 from public.job_postings where canonical_url='https://example.org/job/1') then
    raise exception 'Owner cannot see workspace data';
  end if;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$ begin
  if exists (select 1 from public.profiles) or exists (select 1 from public.profile_entries)
  or exists (select 1 from public.latest_resume_versions) or exists (select 1 from public.job_postings)
  or exists (select 1 from public.ai_usage) or exists (select 1 from public.notifications) then
    raise exception 'Owner data leaked';
  end if;
  if has_function_privilege(current_user, 'public.store_profile(jsonb,jsonb,jsonb)', 'execute') then
    raise exception 'Client can bypass owner selection';
  end if;
end $$;
rollback;
